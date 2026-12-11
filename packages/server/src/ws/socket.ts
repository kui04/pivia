/** `ws` reports an open connection as ready state 1. */
export const WS_READY_STATE_OPEN = 1;

/** Close code for a peer that cannot keep up with the stream. */
const WS_CLOSE_CODE_SLOW_CONSUMER = 1013;

// TODO: One `/ws` carries transcript frames and command responses. On Slow 3G the kernel accepted
// about 2.1MB before `bufferedAmount` reached this mark, so a `set_model` response waited behind
// the stream and hit the client's 30s timeout. Lowering this mark alone cannot drain bytes already
// accepted by the kernel; commands need a separate channel or an acknowledged stream window.
/**
 * Backlog above which a producer stops feeding one socket.
 *
 * The run that produces the data cannot be paused, so backpressure can only apply to the write.
 */
export const WS_PAUSE_BYTES = 1024 * 1024;

/** Largest unsent backlog one client may accumulate before the server drops it. */
export const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;

/** The socket surface a sender writes through. */
export interface OutboundSocket {
    readonly bufferedAmount: number;
    close(code?: number, reason?: string): void;
    readonly readyState: number;
    send(data: string): void;
    terminate(): void;
}

/** One socket as a producer of one kind of message sees it. */
export interface Sender<TMessage> {
    readonly send: (message: TMessage) => void;
    /** True while the client keeps up; a producer holds its queue while this is false. */
    readonly writable: boolean;
}

/**
 * Build the sender of one socket.
 *
 * `@fastify/websocket` buffers without limit, so two marks keep one slow client from growing the
 * heap: past {@link WS_PAUSE_BYTES} the sender reports `writable: false` and its producer holds the
 * queue, and past {@link MAX_WS_BUFFERED_BYTES} the connection is dropped because the client never
 * caught up.
 *
 * A dropped client is terminated, not only closed: a peer that stopped reading never reads the
 * close frame either, so it would keep its backlog and its attachment until the close handshake
 * timed out. `onSlow` receives the backlog, so the caller can log which client it was.
 */
export function createSender<TMessage>(
    socket: OutboundSocket,
    onSlow: (bufferedBytes: number) => void,
): Sender<TMessage> {
    return {
        send(message: TMessage): void {
            if (socket.readyState !== WS_READY_STATE_OPEN) {
                return;
            }
            if (socket.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
                onSlow(socket.bufferedAmount);
                socket.close(WS_CLOSE_CODE_SLOW_CONSUMER, "Slow consumer");
                socket.terminate();
                return;
            }
            socket.send(JSON.stringify(message));
        },
        get writable(): boolean {
            return socket.readyState === WS_READY_STATE_OPEN && socket.bufferedAmount < WS_PAUSE_BYTES;
        },
    };
}
