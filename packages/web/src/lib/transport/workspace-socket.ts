import {
    parseWorkspaceWsServerMessage,
    type WorkspaceWsHandshake,
    type WorkspaceWsServerMessage,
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

/** Active `/ws/workspace` subscription handle. */
export interface WorkspaceSocket {
    close(code?: number, reason?: string): void;
}

/** Lifecycle callbacks for {@link connectWorkspaceSocket}. */
export interface WorkspaceSocketHandlers {
    readonly onClose: (event: WebSocketCloseInfo) => void;
    readonly onMessage: (message: WorkspaceWsServerMessage) => void;
    readonly onOpen?: (() => void) | undefined;
    readonly onProtocolError?: ((reason: string) => void) | undefined;
}

/** Options for {@link connectWorkspaceSocket}. */
export interface WorkspaceSocketOptions {
    readonly handlers: WorkspaceSocketHandlers;
    /** Tier 1/2 handshake anchors (`cursor`). */
    readonly handshake?: undefined | WorkspaceWsHandshake;
    /** Absolute `ws://` or `wss://` URL. Defaults to the current origin and `/ws/workspace`. */
    readonly url?: string | undefined;
    /** WebSocket constructor. Defaults to `globalThis.WebSocket`. */
    readonly WebSocket?: undefined | WebSocketConstructor;
}

/** Builds the default `/ws/workspace` endpoint from the current page origin and optional handshake. */
export function buildWorkspaceSocketUrl(handshake?: WorkspaceWsHandshake, pageUrl?: string): string {
    return buildWebSocketUrl(WS_ENDPOINTS.workspace.buildPath(handshake), pageUrl);
}

/**
 * Connects to `/ws/workspace` and decodes every inbound server frame through
 * {@link parseWorkspaceWsServerMessage}.
 *
 * Malformed or unknown frames are reported to `onProtocolError` and dropped; they never close the
 * socket, so one bad frame cannot stop catalog updates.
 */
export function connectWorkspaceSocket(options: WorkspaceSocketOptions): WorkspaceSocket {
    const SocketImpl = options.WebSocket ?? defaultWebSocketConstructor();
    const url = options.url ?? buildWorkspaceSocketUrl(options.handshake);
    const socket = new SocketImpl(url);
    const { handlers } = options;

    let closed = false;

    socket.onopen = () => {
        if (closed) {
            return;
        }
        handlers.onOpen?.();
    };

    socket.onmessage = (event) => {
        if (closed) {
            return;
        }
        if (typeof event.data !== "string") {
            const reason = "Ignored a non-text workspace WebSocket frame.";
            Log.warn(reason);
            handlers.onProtocolError?.(reason);
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(event.data) as unknown;
        } catch {
            const reason = "Ignored a malformed workspace WebSocket JSON frame.";
            Log.warn(reason);
            handlers.onProtocolError?.(reason);
            return;
        }
        const message = parseWorkspaceWsServerMessage(parsed);
        if (message === null) {
            const reason = "Ignored an invalid workspace WebSocket message.";
            Log.warn(reason);
            handlers.onProtocolError?.(reason);
            return;
        }
        handlers.onMessage(message);
    };

    socket.onclose = (event) => {
        if (closed) {
            return;
        }
        closed = true;
        detachHandlers(socket);
        handlers.onClose({
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
        });
    };

    socket.onerror = () => {
        if (closed) {
            return;
        }
        Log.warn("Workspace WebSocket transport error");
    };

    return {
        close(code, reason) {
            if (closed) {
                return;
            }
            closed = true;
            detachHandlers(socket);
            try {
                socket.close(code, reason);
            } catch (error) {
                Log.warn("Failed to close the workspace socket", error);
            }
        },
    };
}

function detachHandlers(socket: WebSocketLike): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
}
