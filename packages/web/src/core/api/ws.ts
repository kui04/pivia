import type {
    CatalogStreamMessage,
    SessionResponseMessage,
    SessionStreamMessage,
    WsClientMessage,
    WsErrorMessage,
    WsRequestId,
    WsServerMessage,
} from "@pie/protocol";

import {
    SessionResponseMessageSchema,
    WS_AUTH_TOKEN_PROTOCOL_PREFIX,
    WS_HEARTBEAT_INTERVAL_MS,
    WS_HEARTBEAT_TIMEOUT_CLOSE_CODE,
    WS_HEARTBEAT_TIMEOUT_MS,
    WS_SUBPROTOCOL,
    WsServerMessageSchema,
} from "@pie/protocol";
import { Value } from "typebox/value";

import { Logger } from "@/core/logger";

import { WsRequestError } from "./errors";

/** Multiplexed `/ws` client with heartbeat, exponential backoff reconnect, and RPC correlation. */
export interface WsClient {
    connect(): void;
    disconnect(): void;
    getStatus(): WsConnectionStatus;
    request<TType extends keyof WsResponseByRequestType>(
        payload: Extract<WsClientRequestPayload, { type: TType }>,
    ): Promise<WsResponseByRequestType[TType]>;
}

/** Configuration and lifecycle callbacks for {@link createWsClient}. */
export interface WsClientOptions {
    /** Custom socket factory for unit tests; defaults to browser `WebSocket`. */
    readonly createSocket?: ((url: string, protocols: readonly string[]) => WsSocketLike) | undefined;
    /** Returns the active bearer token attached to the `Sec-WebSocket-Protocol` handshake. */
    readonly getToken?: (() => string | undefined) | undefined;
    /** Returns the full `/ws` endpoint URL for the active host. */
    readonly getWsUrl: () => string | undefined;
    /** Interval between outbound application heartbeats; defaults to `WS_HEARTBEAT_INTERVAL_MS`. */
    readonly heartbeatIntervalMs?: number | undefined;
    /** Inbound silence threshold before triggering reconnect; defaults to `WS_HEARTBEAT_TIMEOUT_MS`. */
    readonly heartbeatTimeoutMs?: number | undefined;
    /** Invoked when a socket closes before ever opening (for example after an HTTP 401 upgrade rejection). */
    readonly onHandshakeFailure?: (() => void) | undefined;
    /** Invoked for stream pushes (`catalog:*`, `session:*`) and uncorrelated `ws:error` frames. */
    readonly onMessage?: ((message: WsPushMessage) => void) | undefined;
    /** Invoked whenever {@link WsClient.getStatus} transitions to a new state. */
    readonly onStatusChange?: ((status: WsConnectionStatus) => void) | undefined;
    /** Initial reconnect delay in milliseconds; defaults to `500`. */
    readonly reconnectBaseDelayMs?: number | undefined;
    /** Maximum reconnect backoff delay in milliseconds; defaults to `15_000`. */
    readonly reconnectMaxDelayMs?: number | undefined;
    /** Per-request timeout in milliseconds; defaults to `30_000`. */
    readonly requestTimeoutMs?: number | undefined;
}

/** Union of all non-heartbeat client WebSocket request payloads without `requestId`. */
export type WsClientRequest = Exclude<WsClientMessage, { type: "heartbeat" }>;

/** Client request payload shape before {@link WsClient.request} assigns `requestId`. */
export type WsClientRequestPayload = WsClientRequest extends infer TMessage
    ? TMessage extends { readonly requestId: string }
        ? Omit<TMessage, "requestId">
        : never
    : never;

/** Lifecycle state of the multiplexed `/ws` connection. */
export type WsConnectionStatus = "closed" | "connecting" | "open" | "reconnecting";

/** Unsolicited server messages pushed outside correlated request/response calls. */
export type WsPushMessage = CatalogStreamMessage | SessionStreamMessage | WsErrorMessage;

/** Correlated response message type keyed by client request `type`. */
export interface WsResponseByRequestType {
    readonly "session:attach": Extract<SessionResponseMessage, { type: "session:attached" }>;
    readonly "session:command": Extract<SessionResponseMessage, { type: "session:command-result" }>;
    readonly "session:create": Extract<SessionResponseMessage, { type: "session:created" }>;
    readonly "session:detach": Extract<SessionResponseMessage, { type: "session:detached" }>;
    readonly "session:ui-response": Extract<SessionResponseMessage, { type: "session:ui-response-result" }>;
}

/** Minimal socket surface required by {@link createWsClient}. */
export interface WsSocketLike {
    close(code?: number, reason?: string): void;
    onclose: ((event: { readonly code: number; readonly reason: string }) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onmessage: ((event: { readonly data: unknown }) => void) | null;
    onopen: ((event: unknown) => void) | null;
    readonly readyState: number;
    send(data: string): void;
}

interface PendingRequest {
    readonly reject: (error: Error) => void;
    readonly resolve: (response: SessionResponseMessage) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const WS_CLOSE_CODE_NORMAL = 1000;
const WS_READY_STATE_OPEN = 1;

/**
 * Create a multiplexed `/ws` client following the `@pie/protocol` socket contract.
 *
 * Each inbound frame is validated against the protocol schema of server messages. A frame that fails is
 * dropped with a warning; it never reaches {@link WsClientOptions.onMessage} or a pending request.
 */
export function createWsClient(options: WsClientOptions): WsClient {
    const createSocket = options.createSocket ?? createBrowserSocket;
    const heartbeatIntervalMs = options.heartbeatIntervalMs ?? WS_HEARTBEAT_INTERVAL_MS;
    const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? WS_HEARTBEAT_TIMEOUT_MS;
    const reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    const reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    let activeSocket: null | WsSocketLike = null;
    let heartbeatTimer: null | ReturnType<typeof setInterval> = null;
    let intentionalDisconnect = false;
    let nextRequestSeq = 0;
    let reconnectAttempt = 0;
    let reconnectTimer: null | ReturnType<typeof setTimeout> = null;
    let silenceTimer: null | ReturnType<typeof setTimeout> = null;
    let status: WsConnectionStatus = "closed";

    const pending = new Map<WsRequestId, PendingRequest>();

    const setStatus = (next: WsConnectionStatus): void => {
        if (status === next) {
            return;
        }
        status = next;
        options.onStatusChange?.(next);
    };

    const clearHeartbeatTimers = (): void => {
        if (heartbeatTimer !== null) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
        if (silenceTimer !== null) {
            clearTimeout(silenceTimer);
            silenceTimer = null;
        }
    };

    const clearReconnectTimer = (): void => {
        if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
    };

    const rejectAllPending = (reason: string): void => {
        for (const [requestId, entry] of pending) {
            clearTimeout(entry.timer);
            entry.reject(new WsRequestError("disconnected", reason, requestId));
        }
        pending.clear();
    };

    const resetSilenceTimer = (): void => {
        if (silenceTimer !== null) {
            clearTimeout(silenceTimer);
        }
        silenceTimer = setTimeout(() => {
            silenceTimer = null;
            const socket = activeSocket;
            if (socket === null) {
                return;
            }
            Logger.warn("WebSocket heartbeat timed out; reconnecting");
            // On half-open TCP connections, `socket.close()` can hang in CLOSING until the OS
            // timeout expires, so clean up and schedule reconnect immediately instead of waiting.
            clearHeartbeatTimers();
            clearSocket(socket);
            rejectAllPending("WebSocket heartbeat timed out.");
            socket.close(WS_HEARTBEAT_TIMEOUT_CLOSE_CODE, "Heartbeat timeout");
            if (!intentionalDisconnect) {
                scheduleReconnect();
            }
        }, heartbeatTimeoutMs);
    };

    const startHeartbeat = (): void => {
        clearHeartbeatTimers();
        heartbeatTimer = setInterval(() => {
            if (activeSocket?.readyState === WS_READY_STATE_OPEN) {
                activeSocket.send(JSON.stringify({ type: "heartbeat" }));
            }
        }, heartbeatIntervalMs);
        resetSilenceTimer();
    };

    const clearSocket = (socket: WsSocketLike): void => {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        if (activeSocket === socket) {
            activeSocket = null;
        }
    };

    const closeActiveSocket = (code: number, reason: string): void => {
        if (activeSocket === null) {
            return;
        }
        const socket = activeSocket;
        clearSocket(socket);
        socket.close(code, reason);
    };

    const scheduleReconnect = (): void => {
        clearReconnectTimer();
        setStatus("reconnecting");
        const delayMs = Math.min(reconnectMaxDelayMs, reconnectBaseDelayMs * 2 ** reconnectAttempt);
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (intentionalDisconnect) {
                return;
            }
            const wsUrl = options.getWsUrl();
            if (wsUrl === undefined || wsUrl.length === 0) {
                setStatus("closed");
                return;
            }
            try {
                openSocket();
            } catch (error) {
                Logger.warn("Failed to reopen WebSocket", error);
                setStatus("closed");
            }
        }, delayMs);
    };

    const handleParsedMessage = (parsed: WsServerMessage): void => {
        if (parsed.type === "heartbeat") {
            return;
        }

        if (parsed.type === "ws:error") {
            if (parsed.requestId !== undefined) {
                const entry = pending.get(parsed.requestId);
                if (entry !== undefined) {
                    pending.delete(parsed.requestId);
                    clearTimeout(entry.timer);
                    entry.reject(new WsRequestError(parsed.code, parsed.message, parsed.requestId));
                    return;
                }
            }
            options.onMessage?.(parsed);
            return;
        }

        if (Value.Check(SessionResponseMessageSchema, parsed)) {
            const entry = pending.get(parsed.requestId);
            if (entry !== undefined) {
                pending.delete(parsed.requestId);
                clearTimeout(entry.timer);
                entry.resolve(parsed);
            }
            return;
        }

        options.onMessage?.(parsed);
    };

    const openSocket = (): void => {
        const wsUrl = options.getWsUrl();
        if (wsUrl === undefined || wsUrl.length === 0) {
            setStatus("closed");
            throw new Error("No WebSocket URL is configured.");
        }

        const token = options.getToken?.();
        const protocols =
            token !== undefined && token.length > 0
                ? [WS_SUBPROTOCOL, `${WS_AUTH_TOKEN_PROTOCOL_PREFIX}${token}`]
                : [WS_SUBPROTOCOL];

        let socket: WsSocketLike;
        try {
            socket = createSocket(wsUrl, protocols);
        } catch (error) {
            setStatus("closed");
            throw error;
        }

        let opened = false;
        activeSocket = socket;
        setStatus("connecting");

        socket.onopen = () => {
            if (activeSocket !== socket) {
                return;
            }
            opened = true;
            reconnectAttempt = 0;
            setStatus("open");
            startHeartbeat();
        };

        socket.onmessage = (event) => {
            if (activeSocket !== socket) {
                return;
            }
            resetSilenceTimer();
            if (typeof event.data !== "string") {
                return;
            }
            let parsed: unknown;
            try {
                parsed = JSON.parse(event.data) as unknown;
            } catch {
                Logger.warn("Ignored malformed JSON frame from WebSocket");
                return;
            }
            if (!Value.Check(WsServerMessageSchema, parsed)) {
                Logger.warn("Ignored a frame that does not match the protocol schema");
                return;
            }
            handleParsedMessage(parsed);
        };

        socket.onclose = () => {
            if (activeSocket !== socket) {
                return;
            }
            clearHeartbeatTimers();
            clearSocket(socket);
            rejectAllPending("WebSocket connection closed.");
            if (intentionalDisconnect) {
                setStatus("closed");
                return;
            }
            scheduleReconnect();
            if (!opened) {
                options.onHandshakeFailure?.();
            }
        };

        socket.onerror = () => {
            if (activeSocket !== socket) {
                return;
            }
            Logger.debug("WebSocket error event received");
        };
    };

    return {
        connect(): void {
            intentionalDisconnect = false;
            if (status === "open" || status === "connecting") {
                return;
            }
            clearReconnectTimer();
            openSocket();
        },

        disconnect(): void {
            intentionalDisconnect = true;
            clearReconnectTimer();
            clearHeartbeatTimers();
            reconnectAttempt = 0;
            closeActiveSocket(WS_CLOSE_CODE_NORMAL, "Client disconnected");
            rejectAllPending("WebSocket disconnected.");
            setStatus("closed");
        },

        getStatus(): WsConnectionStatus {
            return status;
        },

        request<TType extends keyof WsResponseByRequestType>(
            payload: Extract<WsClientRequestPayload, { type: TType }>,
        ): Promise<WsResponseByRequestType[TType]> {
            if (activeSocket === null || status !== "open" || activeSocket.readyState !== WS_READY_STATE_OPEN) {
                return Promise.reject(new WsRequestError("disconnected", "WebSocket is not connected."));
            }

            nextRequestSeq += 1;
            const requestId: WsRequestId = `req-${nextRequestSeq}`;
            const message = { ...payload, requestId } as WsClientRequest;

            return new Promise<WsResponseByRequestType[TType]>((resolve, reject) => {
                const timer = setTimeout(() => {
                    if (pending.delete(requestId)) {
                        reject(new WsRequestError("timeout", `Request ${payload.type} timed out.`, requestId));
                    }
                }, requestTimeoutMs);

                pending.set(requestId, {
                    reject,
                    resolve: (response) => {
                        resolve(response as WsResponseByRequestType[TType]);
                    },
                    timer,
                });

                try {
                    activeSocket?.send(JSON.stringify(message));
                } catch (error) {
                    if (pending.delete(requestId)) {
                        clearTimeout(timer);
                        reject(
                            error instanceof Error
                                ? error
                                : new WsRequestError("disconnected", "Failed to send WebSocket frame.", requestId),
                        );
                    }
                }
            });
        },
    };
}

/** Adapt the browser `WebSocket` into {@link WsSocketLike} without leaking DOM event types. */
function createBrowserSocket(url: string, protocols: readonly string[]): WsSocketLike {
    const socket = new WebSocket(url, [...protocols]);
    const wrapper: WsSocketLike = {
        close: (code, reason) => socket.close(code, reason),
        onclose: null,
        onerror: null,
        onmessage: null,
        onopen: null,
        get readyState() {
            return socket.readyState;
        },
        send: (data) => socket.send(data),
    };
    socket.onopen = (event) => wrapper.onopen?.(event);
    socket.onmessage = (event) => wrapper.onmessage?.({ data: event.data });
    socket.onclose = (event) => wrapper.onclose?.({ code: event.code, reason: event.reason });
    socket.onerror = (event) => wrapper.onerror?.(event);
    return wrapper;
}
