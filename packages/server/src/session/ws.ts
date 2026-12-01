import type {
    SessionId,
    SessionRequestMessage,
    SessionResponseMessage,
    SessionSnapshot,
    SessionStreamMessage,
    SessionTranscriptQuery,
} from "@pivia/protocol";

import { SESSION_TRANSCRIPT_INLINE_MAX_BYTES } from "@pivia/protocol";

import type { WsChannelContext } from "../ws/route.ts";
import type { SessionAttachment, SessionRegistry } from "./registry.ts";
import type { SessionRuntime, SessionRuntimeEvent } from "./runtime/index.ts";

import { executeSessionCommand } from "./commands.ts";
import { SessionOutbox } from "./outbound/index.ts";
import { toSessionEvent } from "./wire/index.ts";

/** Mounted session request handlers and attachments on one client WebSocket. */
export interface SessionChannel {
    dispose(): void;
    readonly handlers: SessionRequestHandlers;
}

/** Outbound session messages allowed on a session-scoped {@link WsChannelContext}. */
export type SessionOutboundMessage = SessionResponseMessage | SessionStreamMessage;

/** Request handler map covering every `session:*` client request. */
export type SessionRequestHandlers = {
    readonly [TType in SessionRequestMessage["type"]]: (
        message: Extract<SessionRequestMessage, { type: TType }>,
    ) => void;
};

/** Lifecycle state of one session ID within a client WebSocket connection. */
export type SessionSlot =
    | {
          readonly attachment: SessionAttachment;
          readonly outbox: SessionOutbox;
          readonly state: "attached";
          readonly unsubscribe: () => void;
      }
    | { readonly state: "attaching" };

type AttachRequest = Extract<SessionRequestMessage, { type: "session:attach" }>;
type CommandRequest = Extract<SessionRequestMessage, { type: "session:command" }>;
type CreateRequest = Extract<SessionRequestMessage, { type: "session:create" }>;
type DetachRequest = Extract<SessionRequestMessage, { type: "session:detach" }>;
type UiResponseRequest = Extract<SessionRequestMessage, { type: "session:ui-response" }>;

/** Attach session lifecycle and command handling to a client WebSocket channel. */
export function attachSessionChannel(
    context: WsChannelContext<SessionOutboundMessage>,
    registry: SessionRegistry,
): SessionChannel {
    const slots = new Map<SessionId, SessionSlot>();
    let disposed = false;

    const bindAttachment = (attachment: SessionAttachment, query: SessionTranscriptQuery): null | SessionSnapshot => {
        // A client can disconnect while the runtime opens; detach immediately so nothing leaks.
        if (disposed || !context.isOpen) {
            attachment.detach();
            return null;
        }

        const { runtime } = attachment;
        let currentId = runtime.sessionId;
        const outbox = new SessionOutbox({
            channel: context,
            onError: (error) => {
                context.logger.warn({ err: error, sessionId: currentId }, "failed to write a session message");
            },
            query,
            snapshot: (position) => ({
                sessionId: currentId,
                snapshot: toSessionSnapshot(runtime, position),
                type: "session:snapshot",
            }),
        });

        // Subscribe before reading the snapshot so events landing during snapshot construction arrive
        // afterwards rather than slipping between the two steps.
        const unsubscribe = runtime.subscribe((event) => {
            if (event.type === "replaced") {
                const previousId = currentId;
                const nextId = event.sessionId;
                const existing = slots.get(previousId);
                if (existing?.state === "attached") {
                    slots.delete(previousId);
                    slots.set(nextId, existing);
                }
                currentId = nextId;
                outbox.push({ nextSessionId: nextId, sessionId: previousId, type: "session:replaced" });
                outbox.push({
                    sessionId: nextId,
                    snapshot: toSessionSnapshot(runtime, {}),
                    type: "session:snapshot",
                });
                return;
            }

            if (event.type === "closed") {
                outbox.push({
                    message: "The session was closed.",
                    sessionId: currentId,
                    type: "session:closed",
                });
                // Flush pending messages before dropping only this attachment; `/ws` stays open.
                outbox.close();
                slots.delete(currentId);
                unsubscribe();
                attachment.detach();
                return;
            }

            const message = toSessionStreamMessage(currentId, event);
            if (message !== null) {
                outbox.push(message);
            }
        });

        slots.set(currentId, { attachment, outbox, state: "attached", unsubscribe });

        const snapshot = toSessionSnapshot(runtime, query);
        outbox.recordSnapshot(snapshot);
        return snapshot;
    };

    const attachSession = async (request: AttachRequest): Promise<void> => {
        const { requestId, sessionId } = request;
        if (slots.has(sessionId)) {
            context.sendError("already_attached", "The session is already attached.", requestId);
            return;
        }

        slots.set(sessionId, { state: "attaching" });
        let attachment: null | SessionAttachment;
        try {
            attachment = await registry.attach(sessionId);
        } catch (error) {
            slots.delete(sessionId);
            context.logger.error({ err: error, sessionId }, "failed to attach a session");
            context.sendError("internal_error", "The session could not be opened.", requestId);
            return;
        }

        if (attachment === null) {
            slots.delete(sessionId);
            context.sendError("not_found", "Session not found.", requestId);
            return;
        }

        const query: SessionTranscriptQuery = {
            ...(request.entriesVersion === undefined ? {} : { entriesVersion: request.entriesVersion }),
            ...(request.since === undefined ? {} : { since: request.since }),
        };
        const snapshot = bindAttachment(attachment, query);
        if (snapshot === null) {
            slots.delete(sessionId);
            return;
        }
        context.send({ requestId, snapshot, type: "session:attached" });
    };

    const createSession = async (request: CreateRequest): Promise<void> => {
        let attachment: SessionAttachment;
        try {
            attachment = await registry.create(request.cwd);
        } catch (error) {
            context.logger.error({ err: error }, "failed to create a session");
            context.sendError("internal_error", "The session could not be created.", request.requestId);
            return;
        }

        const snapshot = bindAttachment(attachment, {});
        if (snapshot === null) {
            return;
        }
        context.send({ requestId: request.requestId, snapshot, type: "session:created" });
    };

    const detachSession = (request: DetachRequest): void => {
        const slot = slots.get(request.sessionId);
        if (slot?.state !== "attached") {
            context.sendError("not_attached", "The session is not attached.", request.requestId);
            return;
        }
        slots.delete(request.sessionId);
        slot.outbox.dispose();
        slot.unsubscribe();
        slot.attachment.detach();
        context.send({ requestId: request.requestId, sessionId: request.sessionId, type: "session:detached" });
    };

    const respondUi = (request: UiResponseRequest): void => {
        const slot = slots.get(request.sessionId);
        if (slot?.state !== "attached") {
            context.sendError("not_attached", "The session is not attached.", request.requestId);
            return;
        }
        // The bridge cannot tell an id that never existed from one that already timed out, and
        // either way the dialog is gone.
        if (!slot.attachment.runtime.ui.respond(request.response)) {
            context.sendError("rejected", "The dialog is not waiting for an answer.", request.requestId);
            return;
        }
        context.send({
            requestId: request.requestId,
            sessionId: request.sessionId,
            type: "session:ui-response-result",
        });
    };

    const runCommand = async (request: CommandRequest): Promise<void> => {
        const slot = slots.get(request.sessionId);
        if (slot?.state !== "attached") {
            context.sendError("not_attached", "The session is not attached.", request.requestId);
            return;
        }
        try {
            const result = await executeSessionCommand(slot.attachment.runtime.session, request.command);
            context.send({
                requestId: request.requestId,
                result,
                sessionId: request.sessionId,
                type: "session:command-result",
            });
        } catch (error) {
            // The SDK refuses a command before accepting anything, for example for an unknown
            // model or a prompt during a run without `streamingBehavior`.
            context.logger.warn(
                { command: request.command.type, err: error, sessionId: request.sessionId },
                "session command rejected",
            );
            context.sendError(
                "rejected",
                error instanceof Error ? error.message : "The command was rejected.",
                request.requestId,
            );
        }
    };

    return {
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            for (const slot of slots.values()) {
                if (slot.state === "attached") {
                    slot.outbox.dispose();
                    slot.unsubscribe();
                    slot.attachment.detach();
                }
            }
            slots.clear();
        },
        handlers: {
            "session:attach": (request) => {
                void attachSession(request);
            },
            "session:command": (request) => {
                void runCommand(request);
            },
            "session:create": (request) => {
                void createSession(request);
            },
            "session:detach": detachSession,
            "session:ui-response": respondUi,
        },
    };
}

/** Project one runtime event onto the WebSocket stream message a client receives, or `null` when dropped. */
export function toSessionStreamMessage(sessionId: SessionId, event: SessionRuntimeEvent): null | SessionStreamMessage {
    switch (event.type) {
        case "agent": {
            const payload = toSessionEvent(event.event);
            return payload === null ? null : { event: payload, sessionId, type: "session:event" };
        }
        case "closed":
            return { message: "The session was closed.", sessionId, type: "session:closed" };
        case "extension-error":
            return { error: event.error, sessionId, type: "session:extension-error" };
        case "replaced":
            return { nextSessionId: event.sessionId, sessionId, type: "session:replaced" };
        case "state":
            return { sessionId, state: event.state, type: "session:state" };
        case "transcript":
            return { sessionId, transcript: event.transcript, type: "session:transcript" };
        case "ui-request":
            return { request: event.request, sessionId, type: "session:ui-request" };
        case "ui-resolved":
            return { id: event.id, sessionId, type: "session:ui-resolved" };
    }
}

/** Build a complete snapshot for an attached session. */
function toSessionSnapshot(runtime: SessionRuntime, query: SessionTranscriptQuery): SessionSnapshot {
    return {
        config: runtime.config(),
        liveMessage: runtime.liveMessage,
        pendingUiRequests: runtime.ui.pendingDialogs(),
        sessionId: runtime.sessionId,
        state: runtime.state(),
        transcript: runtime.transcript(query, SESSION_TRANSCRIPT_INLINE_MAX_BYTES),
        ui: runtime.ui.state(),
    };
}
