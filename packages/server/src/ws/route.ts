import type { WsClientMessage, WsErrorCode, WsRequestId, WsServerMessage } from "@pivia/protocol";

import { WS_ENDPOINTS, WS_HEARTBEAT_RELEASE_TIMEOUT_MS, WsClientMessageSchema } from "@pivia/protocol";
import { Value } from "typebox/value";

import type { ServerApp } from "../app.ts";
import type { Logger } from "../logger.ts";
import type { Sender } from "./socket.ts";

import { createHeartbeat } from "./heartbeat.ts";
import { createSender, WS_READY_STATE_OPEN } from "./socket.ts";

/** Options for {@link registerClientSocket}. */
export interface RegisterClientSocketOptions {
    readonly connect: (context: WsChannelContext) => WsClientSession;
    readonly heartbeatIntervalMs: number;
}

/** Narrow capability handed to one domain channel mounted on `/ws`. */
export interface WsChannelContext<TOutbound extends WsServerMessage = WsServerMessage> extends Sender<TOutbound> {
    readonly isOpen: boolean;
    readonly logger: WsLogger;
    readonly sendError: (code: WsErrorCode, message: string, requestId?: WsRequestId) => void;
}

/** Every non-heartbeat client WebSocket message that domain channels handle. */
export type WsClientRequest = Exclude<WsClientMessage, { type: "heartbeat" }>;

/** Mounted domain channels and teardown hook for one connected client socket. */
export interface WsClientSession {
    dispose(): void;
    readonly handlers: WsRequestHandlers;
}

/** Minimal structured logger contract required by WebSocket channels. */
export type WsLogger = Pick<Logger, "error" | "warn">;

/** Exhaustive handler map covering every non-heartbeat client WebSocket request. */
export type WsRequestHandlers = {
    readonly [TType in WsClientRequest["type"]]: (message: Extract<WsClientRequest, { type: TType }>) => void;
};

/**
 * Register the multiplexed `/ws` client endpoint.
 *
 * Authentication is not repeated here: the upgrade runs the shared `onRequest` gate.
 *
 * The route lives inside its own plugin because `@fastify/websocket` installs the `onRoute` hook
 * that recognizes `websocket: true` only when the plugin loads; a route added synchronously on the
 * root instance is queued before that hook, and Fastify would call the handler with `(request,
 * reply)` instead of the socket.
 */
export function registerClientSocket(app: ServerApp, options: RegisterClientSocketOptions): void {
    app.register((instance, _options, done) => {
        // A silent socket keeps its catalog and session attachments counted, so drop it after the
        // release timeout.
        const heartbeat = createHeartbeat({
            intervalMs: options.heartbeatIntervalMs,
            onError: (error) => {
                instance.log.warn({ err: error }, "failed to keep a client socket alive");
            },
            onStale: () => {
                instance.log.debug("dropped a client socket that stopped answering");
            },
            timeoutMs: WS_HEARTBEAT_RELEASE_TIMEOUT_MS,
        });

        instance.addHook("onClose", () => {
            heartbeat.dispose();
        });

        instance.get(WS_ENDPOINTS.client.path, { websocket: true }, (socket, request) => {
            let disposed = false;
            const sender = createSender<WsServerMessage>(socket, (bufferedBytes) => {
                request.log.warn({ bufferedBytes }, "closing a slow client socket");
            });
            const send = (message: WsServerMessage): void => {
                if (disposed) {
                    return;
                }
                sender.send(message);
            };
            const sendError = (code: WsErrorCode, message: string, requestId?: WsRequestId): void => {
                send({
                    code,
                    message,
                    ...(requestId === undefined ? {} : { requestId }),
                    type: "ws:error",
                });
            };
            const context: WsChannelContext = {
                get isOpen() {
                    return !disposed && socket.readyState === WS_READY_STATE_OPEN;
                },
                logger: request.log,
                send,
                sendError,
                get writable() {
                    return !disposed && sender.writable;
                },
            };
            const clientSession = options.connect(context);
            heartbeat.track(socket, () => {
                send({ type: "heartbeat" });
            });
            socket.on("message", (data) => {
                heartbeat.markAlive(socket);
                if (disposed) {
                    return;
                }
                handleRawMessage(frameText(data), clientSession.handlers, sendError);
            });
            const cleanup = (): void => {
                if (disposed) {
                    return;
                }
                disposed = true;
                heartbeat.untrack(socket);
                clientSession.dispose();
            };
            socket.on("close", cleanup);
            socket.on("error", cleanup);
        });

        done();
    });
}

/** Decode an inbound `ws` frame payload into UTF-8 text. */
function frameText(data: ArrayBuffer | Buffer | Buffer[]): string {
    if (data instanceof ArrayBuffer) {
        return Buffer.from(data).toString("utf8");
    }
    if (Array.isArray(data)) {
        return Buffer.concat(data).toString("utf8");
    }
    return data.toString("utf8");
}

/** Parse, validate, and dispatch one raw JSON frame received from the client. */
function handleRawMessage(
    text: string,
    handlers: WsRequestHandlers,
    sendError: (code: WsErrorCode, message: string, requestId?: WsRequestId) => void,
): void {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        sendError("invalid_request", "Message must be valid JSON.");
        return;
    }
    const requestId = readRequestId(parsed);
    if (!Value.Check(WsClientMessageSchema, parsed)) {
        sendError("invalid_request", "Invalid WebSocket message.", requestId);
        return;
    }
    if (parsed.type === "heartbeat") {
        return;
    }
    // Correlated-union indexing loses the discriminant relation in TypeScript, so narrow once here.
    const handler = handlers[parsed.type] as (payload: WsClientRequest) => void;
    handler(parsed);
}

/** Extract a valid correlation id from an untrusted JSON value so validation errors can echo it. */
function readRequestId(value: unknown): undefined | WsRequestId {
    if (typeof value !== "object" || value === null || !("requestId" in value)) {
        return undefined;
    }
    const candidate = value.requestId;
    return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}
