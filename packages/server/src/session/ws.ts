import type { SessionMessage, SessionSnapshot, SessionTranscriptQuery } from "@pivia/protocol";
import type { FastifyRequest } from "fastify";

import {
    NewSessionHandshakeQuerySchema,
    SESSION_CLOSE_CODE,
    SESSION_TRANSCRIPT_INLINE_MAX_BYTES,
    SessionPathParamsSchema,
    SessionTranscriptQuerySchema,
    WS_CLOSE_CODE,
    WS_ENDPOINTS,
    WS_HEARTBEAT_RELEASE_TIMEOUT_MS,
} from "@pivia/protocol";
import { Value } from "typebox/value";

import type { ServerApp } from "../app.ts";
import type { Sender } from "../ws/socket.ts";
import type { SessionAttachment, SessionRegistry } from "./registry.ts";
import type { SessionRuntime } from "./runtime.ts";

import { createHeartbeat } from "../ws/heartbeat.ts";
import { createSender, WS_READY_STATE_OPEN } from "../ws/socket.ts";
import { SessionOutbox } from "./outbound/index.ts";
import { toSessionMessage } from "./wire/index.ts";

/**
 * What a stream needs from its socket.
 *
 * The routes build one from the `ws` connection they receive, so no helper takes a `WebSocket`
 * parameter: `@typescript-eslint/no-unsafe-class-instance-assignment` cannot tell that the socket
 * came from `ws`'s own upgrade handler rather than from a fake object.
 */
interface SessionSink extends Sender<SessionMessage> {
    close(code: number): void;
    readonly isOpen: boolean;
    /** Listen for a close and a transport error; either one ends the attachment. */
    onClose(listener: () => void): void;
}

/**
 * Register `/ws/sessions/new` and `/ws/sessions/:id`.
 *
 * The socket owns the attachment: opening it attaches one client, closing it detaches that client
 * and leaves a running session working in the background.
 *
 * The routes live inside their own plugin for the same reason as the catalog route:
 * `@fastify/websocket` installs the `onRoute` hook that recognizes `websocket: true` only when the
 * plugin loads, and a route added synchronously on the root instance is queued before that hook.
 *
 * Handshakes are validated here instead of through `schema`: the socket is already upgraded when
 * the handler runs, so a refusal has to be expressed as a close code anyway.
 *
 * `heartbeatIntervalMs` is passed in so a test can shorten it.
 */
export function registerSessionSockets(app: ServerApp, registry: SessionRegistry, heartbeatIntervalMs: number): void {
    app.register((instance, _options, done) => {
        // A socket that stopped answering keeps its attachment counted, which would pin its runtime.
        const heartbeat = createHeartbeat({
            intervalMs: heartbeatIntervalMs,
            onError: (error) => {
                instance.log.warn({ err: error }, "failed to keep a session socket alive");
            },
            onStale: () => {
                instance.log.debug("dropped a session socket that stopped answering");
            },
            timeoutMs: WS_HEARTBEAT_RELEASE_TIMEOUT_MS,
        });
        instance.addHook("onClose", () => {
            heartbeat.dispose();
        });

        const register = (path: string, open: (sink: SessionSink, request: FastifyRequest) => Promise<void>): void => {
            instance.get(path, { websocket: true }, (socket, request) => {
                const sender = createSender<SessionMessage>(socket, (bufferedBytes) => {
                    request.log.warn({ bufferedBytes }, "closing a slow session socket");
                });
                const sink: SessionSink = {
                    close: (code) => {
                        socket.close(code);
                    },
                    get isOpen() {
                        return socket.readyState === WS_READY_STATE_OPEN;
                    },
                    onClose: (listener) => {
                        socket.on("close", listener);
                        socket.on("error", listener);
                    },
                    send: (message) => {
                        sender.send(message);
                    },
                    get writable() {
                        return sender.writable;
                    },
                };
                // The heartbeat bypasses the outbox: it is transport work, not session data.
                heartbeat.track(socket, () => {
                    sink.send({ type: "heartbeat" });
                });
                // Any inbound frame proves that the client is still there; this route reads no payload.
                socket.on("message", () => {
                    heartbeat.markAlive(socket);
                });
                socket.on("close", () => {
                    heartbeat.untrack(socket);
                });
                void open(sink, request);
            });
        };

        register(WS_ENDPOINTS.sessionNew.path, (sink, request) => createSession(sink, request, registry));
        register(WS_ENDPOINTS.session.path, (sink, request) => openSession(sink, request, registry));
        done();
    });
}

/** Send one failure and close; a browser cannot read the body of a refused upgrade. */
function closeWithError(sink: SessionSink, message: string, code: number): void {
    if (!sink.isOpen) {
        return;
    }
    sink.send({ message, type: "session:error" });
    sink.close(code);
}

/** Create a session for a new socket and stream it to that client. */
async function createSession(sink: SessionSink, request: FastifyRequest, registry: SessionRegistry): Promise<void> {
    if (!Value.Check(NewSessionHandshakeQuerySchema, request.query)) {
        closeWithError(sink, "A session needs a working directory.", WS_CLOSE_CODE.normal);
        return;
    }
    let attachment: SessionAttachment;
    try {
        attachment = await registry.create(request.query.cwd);
    } catch (error) {
        request.log.error({ err: error }, "failed to create a session");
        closeWithError(sink, "The session could not be created.", WS_CLOSE_CODE.internalError);
        return;
    }
    stream(sink, attachment, {}, request);
}

/** Attach one socket to an open or on-disk session. */
async function openSession(sink: SessionSink, request: FastifyRequest, registry: SessionRegistry): Promise<void> {
    if (!Value.Check(SessionPathParamsSchema, request.params)) {
        sink.close(SESSION_CLOSE_CODE.sessionNotFound);
        return;
    }
    // A cursor that does not decode is not worth closing the socket for: the snapshot falls back to
    // the full transcript, which is what a client without a cursor needs anyway.
    const query = Value.Check(SessionTranscriptQuerySchema, request.query) ? request.query : {};
    let attachment: null | SessionAttachment;
    try {
        attachment = await registry.attach(request.params.id);
    } catch (error) {
        request.log.error({ err: error }, "failed to open a session");
        closeWithError(sink, "The session could not be opened.", WS_CLOSE_CODE.internalError);
        return;
    }
    if (attachment === null) {
        sink.close(SESSION_CLOSE_CODE.sessionNotFound);
        return;
    }
    stream(sink, attachment, query, request);
}

/** Stream the session to one client, starting with the snapshot it renders from. */
function stream(
    sink: SessionSink,
    attachment: SessionAttachment,
    query: SessionTranscriptQuery,
    request: FastifyRequest,
): void {
    // A client can leave while the runtime opens. Nothing would ever detach that attachment: the
    // socket's close event has already fired, and a listener registered now never runs.
    if (!sink.isOpen) {
        attachment.detach();
        return;
    }
    const { runtime } = attachment;
    // A token is one event, and a display shows at most one update per frame. The outbox merges one
    // frame of deltas and keeps only its newest state, so the socket carries display work only. A
    // client that fell too far behind receives one snapshot with only the entries it misses, so it
    // converges without a reconnect.
    const outbox = new SessionOutbox({
        channel: sink,
        onError: (error) => {
            request.log.warn({ err: error }, "failed to write a session message");
        },
        query,
        snapshot: (position) => ({ snapshot: toSnapshot(runtime, position), type: "session:snapshot" }),
    });
    // Subscribe before the snapshot is read: an event that lands while it is built must arrive after
    // it, not slip between the two steps.
    const unsubscribe = runtime.subscribe((event) => {
        const message = toSessionMessage(event);
        if (message !== null) {
            outbox.push(message);
        }
        if (event.type === "closed") {
            // The runtime is gone: deliver whatever the client has not received, so the close frame
            // stays behind it. A client that was already behind gets the close code alone.
            outbox.close();
            sink.close(SESSION_CLOSE_CODE.sessionClosed);
        }
    });
    sink.onClose(() => {
        outbox.dispose();
        unsubscribe();
        attachment.detach();
    });
    // The snapshot goes out at once: a delta means nothing before the state it belongs to, and a
    // client that just opened the page must not wait for a frame.
    outbox.send({ snapshot: toSnapshot(runtime, query), type: "session:snapshot" });
}

/** Everything a client needs to render the session body. */
function toSnapshot(runtime: SessionRuntime, query: SessionTranscriptQuery): SessionSnapshot {
    return {
        liveMessage: runtime.liveMessage,
        pendingUiRequests: runtime.ui.pendingDialogs(),
        sessionId: runtime.sessionId,
        state: runtime.state(),
        transcript: runtime.transcript(query, SESSION_TRANSCRIPT_INLINE_MAX_BYTES),
        ui: runtime.ui.uiState(),
    };
}
