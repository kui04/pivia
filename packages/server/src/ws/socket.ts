import { WS_CLOSE_CODE } from "@pivia/protocol";

/** `ws` reports an open connection as ready state 1. */
export const WS_READY_STATE_OPEN = 1;

/**
 * Backlog above which a producer stops feeding one socket.
 *
 * A client that reads slower than the server writes cannot be slowed down by pausing the run that
 * produces the data, so the only place backpressure can apply is the write itself. Holding the
 * backlog here keeps the socket from growing while the client catches up, and a producer that can
 * merge its updates loses nothing by waiting.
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
    send(message: TMessage): void;
    /** True while the client keeps up; a producer holds its queue while this is false. */
    readonly writable: boolean;
}

/**
 * Build the sender of one socket.
 *
 * `@fastify/websocket` buffers without limit while a client stops reading, so a streaming run
 * would grow the process heap with frames the client may never receive.
 *
 * Two limits follow from that. Past {@link WS_PAUSE_BYTES} the sender reports `writable: false`
 * and the producer holds its queue, which is the backpressure signal. Past
 * {@link MAX_WS_BUFFERED_BYTES} the client never caught up, so the connection is dropped; the
 * client reconnects and resumes from its cursor, which costs one snapshot slice rather than the
 * whole backlog.
 *
 * The slow client is terminated instead of only closed. A peer that stopped reading never reads
 * the close frame either, so closing alone would keep the backlog and the attachment alive until
 * the close handshake timed out.
 *
 * `onSlow` receives the backlog size, so the caller can log which client was dropped.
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
                socket.close(WS_CLOSE_CODE.slowConsumer, "Slow consumer");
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
