import { WS_READY_STATE_OPEN } from "./socket.ts";

/** Liveness tracking over a set of sockets. */
export interface Heartbeat {
    /** Stop the timer and forget every socket. */
    dispose(): void;
    /** Record one frame from a tracked socket: the client's heartbeat keeps it alive. */
    markAlive(socket: HeartbeatSocket): void;
    /** Number of sockets currently tracked. */
    readonly size: number;
    /** Track one socket; `beat` runs on every tick to send the application heartbeat. */
    track(socket: HeartbeatSocket, beat?: () => void): void;
    /** Stop tracking one socket, for example after it closed. */
    untrack(socket: HeartbeatSocket): void;
}

/** Options for {@link createHeartbeat}. */
export interface HeartbeatOptions {
    /** Beat interval in milliseconds; `0` disables the heartbeat. */
    readonly intervalMs: number;
    /** Receives an error thrown by `beat`, `terminate`, or `onStale`; the tick continues either way. */
    readonly onError?: ((error: unknown) => void) | undefined;
    /** Receives each socket that stayed silent past its timeout, before it is terminated. */
    readonly onStale?: ((socket: HeartbeatSocket) => void) | undefined;
    /** Silence in milliseconds after which a socket is terminated; rounded up to a whole tick. */
    readonly timeoutMs: number;
}

/** The part of a `ws` socket the heartbeat uses. */
export interface HeartbeatSocket {
    readonly readyState: number;
    terminate(): void;
}

/** What the heartbeat remembers about one socket. */
interface TrackedSocket {
    /** Sends the application-level heartbeat to this socket. */
    readonly beat?: (() => void) | undefined;
    /** Ticks since the last frame this socket sent. */
    missed: number;
}

/**
 * Start the liveness heartbeat of one WebSocket route.
 *
 * Every tick sends the application heartbeat, and a client frame is the only signal that keeps a
 * socket alive. A silent socket is terminated rather than closed: a peer that stopped answering
 * cannot finish a close handshake either, and it would otherwise keep its attachment counted.
 */
export function createHeartbeat(options: HeartbeatOptions): Heartbeat {
    if (!Number.isFinite(options.intervalMs) || options.intervalMs < 0) {
        throw new Error("intervalMs must be a non-negative finite number.");
    }
    if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0) {
        throw new Error("timeoutMs must be a non-negative finite number.");
    }
    // Every socket receives one beat before it can be dropped, so a timeout below one interval means
    // "on the next tick" rather than "before the first heartbeat".
    const maxMissed = options.intervalMs > 0 ? Math.max(1, Math.ceil(options.timeoutMs / options.intervalMs)) : 0;
    const sockets = new Map<HeartbeatSocket, TrackedSocket>();
    let timer: NodeJS.Timeout | undefined;

    /**
     * Report one failure without letting the reporter abort the tick: an exception that escapes the
     * timer callback would stop the process.
     */
    const reportFailure = (error: unknown): void => {
        try {
            options.onError?.(error);
        } catch {
            // Nothing can report a reporter that throws.
        }
    };

    /** Terminate one socket without letting a failure escape the tick. */
    const terminate = (socket: HeartbeatSocket): void => {
        try {
            socket.terminate();
        } catch (error) {
            reportFailure(error);
        }
    };

    const tick = (): void => {
        for (const [socket, tracked] of sockets) {
            if (socket.readyState !== WS_READY_STATE_OPEN) {
                sockets.delete(socket);
                continue;
            }
            tracked.missed += 1;
            if (tracked.missed > maxMissed) {
                sockets.delete(socket);
                try {
                    options.onStale?.(socket);
                } catch (error) {
                    reportFailure(error);
                }
                terminate(socket);
                continue;
            }
            try {
                tracked.beat?.();
            } catch (error) {
                // A socket that cannot be written to is dropped; its client resumes on a new connection.
                sockets.delete(socket);
                reportFailure(error);
                terminate(socket);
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
            const tracked = sockets.get(socket);
            if (tracked !== undefined) {
                tracked.missed = 0;
            }
        },
        get size() {
            return sockets.size;
        },
        track(socket, beat) {
            if (timer !== undefined) {
                sockets.set(socket, { beat, missed: 0 });
            }
        },
        untrack(socket) {
            sockets.delete(socket);
        },
    };
}
