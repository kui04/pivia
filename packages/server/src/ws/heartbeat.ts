import { WS_READY_STATE_OPEN } from "./socket.ts";

/**
 * Default interval of the protocol-level ping.
 *
 * A client that stopped answering is terminated one interval later, so a half-open link is cleaned
 * up within a minute instead of waiting for a TCP timeout.
 */
export const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 30_000;

/** Liveness tracking over a set of sockets. */
export interface Heartbeat {
    /** Stop the timer and forget every socket. */
    dispose(): void;
    /** Record a pong from one tracked socket. */
    markAlive(socket: HeartbeatSocket): void;
    /** Number of sockets currently tracked. */
    readonly size: number;
    /** Start tracking one socket; it receives its first one interval from now. */
    track(socket: HeartbeatSocket): void;
    /** Stop tracking one socket, for example after it closed. */
    untrack(socket: HeartbeatSocket): void;
}

/** Options for {@link createHeartbeat}. */
export interface HeartbeatOptions {
    /** Ping interval in milliseconds; `0` disables the heartbeat. */
    readonly intervalMs: number;
    /** Receives an error thrown by `ping` or `terminate`; the socket is dropped either way. */
    readonly onError?: ((error: unknown) => void) | undefined;
    /** Receives each socket that missed a pong, before it is terminated. */
    readonly onStale?: ((socket: HeartbeatSocket) => void) | undefined;
}

/** The part of a `ws` socket the heartbeat uses. */
export interface HeartbeatSocket {
    ping(): void;
    readonly readyState: number;
    terminate(): void;
}

/**
 * Start a protocol-level ping/pong heartbeat.
 *
 * Browsers answer a ping in their network stack, so this needs no client code and no extra message
 * on the session wire. A half-open socket is worse than a closed one: it keeps its attachment
 * counted, so the runtime behind it is never released and the catalog row stays attached forever.
 */
export function createHeartbeat(options: HeartbeatOptions): Heartbeat {
    if (!Number.isFinite(options.intervalMs) || options.intervalMs < 0) {
        throw new Error("intervalMs must be a non-negative finite number.");
    }
    const sockets = new Map<HeartbeatSocket, boolean>();
    let timer: NodeJS.Timeout | undefined;

    const tick = (): void => {
        for (const [socket, alive] of sockets) {
            if (socket.readyState !== WS_READY_STATE_OPEN) {
                sockets.delete(socket);
                continue;
            }
            if (!alive) {
                sockets.delete(socket);
                options.onStale?.(socket);
                try {
                    socket.terminate();
                } catch (error) {
                    options.onError?.(error);
                }
                continue;
            }
            sockets.set(socket, false);
            try {
                socket.ping();
            } catch (error) {
                sockets.delete(socket);
                options.onError?.(error);
            }
        }
    };

    if (options.intervalMs > 0) {
        timer = setInterval(tick, options.intervalMs);
        // A heartbeat must never keep the process or a test run alive on its own.
        timer.unref();
    }

    return {
        dispose() {
            if (timer !== undefined) {
                clearInterval(timer);
                timer = undefined;
            }
            sockets.clear();
        },
        markAlive(socket) {
            if (sockets.has(socket)) {
                sockets.set(socket, true);
            }
        },
        get size() {
            return sockets.size;
        },
        track(socket) {
            if (timer !== undefined) {
                sockets.set(socket, true);
            }
        },
        untrack(socket) {
            sockets.delete(socket);
        },
    };
}
