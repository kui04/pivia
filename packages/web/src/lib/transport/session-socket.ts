import {
    assertNever,
    classifySessionClose,
    parseSessionWsServerMessage,
    SESSION_CLOSE_CODE,
    type SessionCloseReason,
    type SessionHandshake,
    type SessionId,
    type SessionRpcCommand,
    type SessionRpcServerMessage,
    type SessionSyncFrame,
    type SessionWsClientMessage,
    WS_ENDPOINTS,
} from "@pivia/protocol";

import { Log } from "../log";
import {
    buildWebSocketUrl,
    defaultWebSocketConstructor,
    type WebSocketCloseInfo,
    type WebSocketConstructor,
    type WebSocketLike,
} from "./websocket";

/** RPC protocol error envelope delivered over `/ws/sessions/:id`. */
export type SessionRpcErrorMessage = Extract<SessionRpcServerMessage, { readonly type: "rpc:error" }>;

/** RPC response envelope delivered over `/ws/sessions/:id`. */
export type SessionRpcResponseMessage = Extract<SessionRpcServerMessage, { readonly type: "rpc:response" }>;

/** Successful RPC response; {@link SessionSocket.sendCommand} resolves only with this variant. */
export type SessionRpcSuccessMessage = Extract<
    SessionRpcServerMessage,
    { readonly success: true; readonly type: "rpc:response" }
>;

/** One close event with the classification the store uses to decide about a reconnect. */
export interface SessionSocketClose extends WebSocketCloseInfo {
    readonly classification: SessionCloseReason;
}

/** Options for {@link SessionSocket}. */
export interface SessionSocketOptions {
    /** Optional Tier 1/2 handshake anchors (`cursor`, `hint`). */
    readonly handshake?: SessionHandshake | undefined;
    readonly onClose?: ((close: SessionSocketClose) => void) | undefined;
    /** Receives transport errors. A close event normally follows. */
    readonly onError?: ((message: string) => void) | undefined;
    readonly onOpen?: (() => void) | undefined;
    /** Receives uncorrelated RPC protocol errors (such as a rejected extension UI response). */
    readonly onRpcError?: ((error: SessionRpcErrorMessage) => void) | undefined;
    /** Receives decoded Sync lane frames (`sync:*`). */
    readonly onSyncFrame?: ((frame: SessionSyncFrame) => void) | undefined;
    readonly sessionId: SessionId;
    /** Absolute `ws://` or `wss://` URL. Defaults to the current origin and `/ws/sessions/:id`. */
    readonly url?: string | undefined;
    /** WebSocket constructor. Defaults to `globalThis.WebSocket`. */
    readonly WebSocket?: undefined | WebSocketConstructor;
}

/** Extension UI answer accepted by {@link SessionSocket.sendUiResponse}. */
export type SessionUiResponse = Extract<SessionWsClientMessage, { readonly type: "rpc:ui_response" }>["response"];

interface PendingCommand {
    readonly command: string;
    readonly reject: (error: Error) => void;
    readonly resolve: (message: SessionRpcSuccessMessage) => void;
}

/** A correlated command response that reported failure or a protocol error. */
export class SessionCommandError extends Error {
    readonly code: string | undefined;
    readonly command: string;

    constructor(command: string, message: string, code?: string) {
        super(message);
        this.name = "SessionCommandError";
        this.command = command;
        this.code = code;
    }
}

/** A command that never received its response because the socket closed. */
export class SessionSocketClosedError extends Error {
    readonly classification: SessionCloseReason;

    constructor(classification: SessionCloseReason) {
        super(`The session socket closed (${classification}).`);
        this.name = "SessionSocketClosedError";
        this.classification = classification;
    }
}

const WS_READY_STATE_OPEN = 1;

/** Builds the default endpoint from a page URL and optional Tier 1/2 handshake anchors. */
export function buildSessionSocketUrl(sessionId: SessionId, handshake?: SessionHandshake, pageUrl?: string): string {
    return buildWebSocketUrl(WS_ENDPOINTS.session.buildPath({ id: sessionId }, handshake), pageUrl);
}

let fallbackCommandId = 0;

/**
 * WebSocket client for one session runtime.
 *
 * Control commands are correlated by `id`: the promise settles on the matching `response` or
 * protocol `error`. `extension_ui_response` bypasses that table because the server handles UI
 * answers out of band. Every pending command is rejected when the socket closes, so a reconnect
 * cannot leave a caller waiting forever.
 */
export class SessionSocket {
    /** True after {@link close} or a server-side close. */
    get isClosed(): boolean {
        return this.closed;
    }
    private closed = false;
    private closeReason: null | SessionCloseReason = null;
    private readonly handshake: SessionHandshake;
    private readonly onClose: ((close: SessionSocketClose) => void) | undefined;
    private readonly onError: ((message: string) => void) | undefined;
    private readonly onOpen: (() => void) | undefined;
    private readonly onRpcError: ((error: SessionRpcErrorMessage) => void) | undefined;
    private readonly onSyncFrame: ((frame: SessionSyncFrame) => void) | undefined;

    private readonly outbox: string[] = [];
    private readonly pending = new Map<string, PendingCommand>();
    private readonly sessionId: SessionId;
    private socket: null | WebSocketLike = null;
    private readonly socketConstructor: undefined | WebSocketConstructor;
    private readonly url: string | undefined;

    constructor(options: SessionSocketOptions) {
        this.sessionId = options.sessionId;
        this.handshake = options.handshake ?? {};
        this.url = options.url;
        this.socketConstructor = options.WebSocket;
        this.onOpen = options.onOpen;
        this.onSyncFrame = options.onSyncFrame;
        this.onRpcError = options.onRpcError;
        this.onClose = options.onClose;
        this.onError = options.onError;
    }

    /** Closes the socket from this client and rejects every pending command. */
    close(): void {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this.closeReason = "client";
        this.outbox.length = 0;

        const socket = this.socket;
        this.socket = null;
        if (socket !== null) {
            // Drop the handlers so the close handshake cannot report a second close event.
            socket.onopen = null;
            socket.onmessage = null;
            socket.onclose = null;
            socket.onerror = null;
            try {
                socket.close(SESSION_CLOSE_CODE.normal, "Client closed");
            } catch (error) {
                Log.warn("Failed to close the session socket", error);
            }
        }

        this.rejectPending(new SessionSocketClosedError("client"));
        this.onClose?.({
            classification: "client",
            code: SESSION_CLOSE_CODE.normal,
            reason: "Client closed",
            wasClean: true,
        });
    }

    /** Opens the socket. Calling it again after a successful open does nothing. */
    connect(): void {
        if (this.socket !== null || this.closed) {
            return;
        }

        const constructor = this.socketConstructor ?? defaultWebSocketConstructor();
        const url = this.url ?? buildSessionSocketUrl(this.sessionId, this.handshake);
        const socket = new constructor(url);
        this.socket = socket;

        socket.onopen = () => {
            if (this.closed) {
                return;
            }
            this.flushOutbox();
            this.onOpen?.();
        };
        socket.onmessage = (event) => {
            this.receive(event.data);
        };
        socket.onclose = (event) => {
            this.handleServerClose(event);
        };
        socket.onerror = () => {
            this.onError?.("The session connection failed.");
        };
    }

    /**
     * Sends one control command and resolves with its matching successful response.
     *
     * A command without an `id` gets one; a supplied `id` is reused so a caller can correlate a
     * command with its own state. Commands sent before the socket opens are queued in order.
     * A failed response or a correlated protocol error rejects with {@link SessionCommandError}.
     */
    sendCommand(command: SessionRpcCommand): Promise<SessionRpcSuccessMessage> {
        if (this.closed) {
            return Promise.reject(new SessionSocketClosedError(this.closeReason ?? "client"));
        }
        const id = command.id ?? createCommandId();
        if (this.pending.has(id)) {
            return Promise.reject(
                new SessionCommandError(command.type, "A command with this id is still pending.", id),
            );
        }

        const payload = { ...command, id } satisfies SessionRpcCommand;
        const envelope = { command: payload, type: "rpc:command" } satisfies SessionWsClientMessage;
        const promise = new Promise<SessionRpcSuccessMessage>((resolve, reject) => {
            this.pending.set(id, { command: command.type, reject, resolve });
        });

        try {
            this.sendRaw(JSON.stringify(envelope));
        } catch (error) {
            this.pending.delete(id);
            const message = error instanceof Error ? error.message : String(error);
            return Promise.reject(new SessionCommandError(command.type, message, id));
        }
        return promise;
    }

    /**
     * Sends one extension UI answer without adding it to the command table.
     *
     * The server dispatches these out of band, so a long prompt or compaction on the same socket
     * must not delay the answer that unblocks it.
     */
    sendUiResponse(response: SessionUiResponse): void {
        if (this.closed) {
            throw new SessionSocketClosedError(this.closeReason ?? "client");
        }
        const envelope = { response, type: "rpc:ui_response" } satisfies SessionWsClientMessage;
        this.sendRaw(JSON.stringify(envelope));
    }

    private flushOutbox(): void {
        const socket = this.socket;
        if (socket === null) {
            return;
        }
        while (this.outbox.length > 0 && socket.readyState === WS_READY_STATE_OPEN) {
            const data = this.outbox.shift();
            if (data !== undefined) {
                socket.send(data);
            }
        }
    }

    private handleServerClose(event: CloseEvent): void {
        if (this.closed) {
            return;
        }
        this.closed = true;
        const socket = this.socket;
        this.socket = null;
        if (socket !== null) {
            socket.onopen = null;
            socket.onmessage = null;
            socket.onclose = null;
            socket.onerror = null;
        }
        this.outbox.length = 0;

        const classification = classifySessionClose(event.code);
        this.closeReason = classification;
        this.rejectPending(new SessionSocketClosedError(classification));
        this.onClose?.({
            classification,
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
        });
    }

    private receive(data: unknown): void {
        if (this.closed || typeof data !== "string") {
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(data) as unknown;
        } catch {
            Log.warn("Ignored a malformed session WebSocket message");
            return;
        }
        const message = parseSessionWsServerMessage(parsed);
        if (message === null) {
            Log.warn("Ignored an invalid session WebSocket message");
            return;
        }
        switch (message.type) {
            case "rpc:error":
                this.settleError(message);
                return;
            case "rpc:response":
                this.settleResponse(message);
                return;
            case "sync:delta":
            case "sync:replay":
            case "sync:resync":
            case "sync:snapshot":
                this.onSyncFrame?.(message);
                return;
            default:
                return assertNever(message);
        }
    }

    private rejectPending(error: SessionSocketClosedError): void {
        const pending = [...this.pending.values()];
        this.pending.clear();
        for (const command of pending) {
            command.reject(error);
        }
    }

    private sendRaw(data: string): void {
        const socket = this.socket;
        if (socket === null || socket.readyState !== WS_READY_STATE_OPEN) {
            this.outbox.push(data);
            return;
        }
        socket.send(data);
    }

    private settleError(message: SessionRpcErrorMessage): void {
        const id = message.id;
        if (id !== undefined) {
            const pending = this.pending.get(id);
            if (pending !== undefined) {
                this.pending.delete(id);
                pending.reject(new SessionCommandError(pending.command, message.message, message.code));
                return;
            }
        }
        // A UI answer carries the request id, not a command id, and the server reports a rejected
        // one as a protocol error. Deliver it so the caller can surface the failure.
        this.onRpcError?.(message);
    }

    private settleResponse(message: SessionRpcResponseMessage): void {
        const id = message.id;
        if (id === undefined) {
            Log.debug("Ignored a session response without a command id", message.command);
            return;
        }
        const pending = this.pending.get(id);
        if (pending === undefined) {
            Log.debug("Ignored a session response for an unknown command", message.command);
            return;
        }
        this.pending.delete(id);
        if (message.success) {
            pending.resolve(message);
            return;
        }
        pending.reject(new SessionCommandError(pending.command, message.error));
    }
}

function createCommandId(): string {
    // `randomUUID` is missing outside secure contexts, but the DOM types declare it always present.
    const cryptoApi = globalThis.crypto as Crypto | undefined;
    if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
        return cryptoApi.randomUUID();
    }
    fallbackCommandId += 1;
    return `command-${String(fallbackCommandId)}`;
}
