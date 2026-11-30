import { WS_CLOSE_CODE } from "@pivia/protocol";

/** `ws` reports an open connection as ready state 1. */
export const WS_READY_STATE_OPEN = 1;

/** Largest unsent backlog one client may accumulate before the server drops it. */
export const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;

/** The socket surface a sender writes through. */
export interface OutboundSocket {
    readonly bufferedAmount: number;
    close(code?: number, reason?: string): void;
    readonly readyState: number;
    send(data: string): void;
}

/**
 * Build a sender that writes one JSON frame per message.
 *
 * `@fastify/websocket` buffers without limit while a client stops reading. A streaming run would
 * then grow the process heap with frames the client may never receive, so a socket whose backlog
 * passes {@link MAX_WS_BUFFERED_BYTES} is closed with `1013` instead. The client reconnects and
 * resumes from its cursor, which costs one snapshot slice rather than the whole backlog.
 *
 * `onSlow` receives the backlog size, so the caller can log which client was dropped.
 */
export function createSender(
    socket: OutboundSocket,
    onSlow: (bufferedBytes: number) => void,
): (message: unknown) => void {
    return (message) => {
        if (socket.readyState !== WS_READY_STATE_OPEN) {
            return;
        }
        if (socket.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
            onSlow(socket.bufferedAmount);
            socket.close(WS_CLOSE_CODE.slowConsumer, "Slow consumer");
            return;
        }
        socket.send(JSON.stringify(message));
    };
}
