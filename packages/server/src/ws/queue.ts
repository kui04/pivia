import type { Sender } from "./socket.ts";

/** Window that groups queued messages into one frame, matching a 60 Hz display. */
export const QUEUE_FRAME_MS = 16;

/** Options for {@link OutboundQueue}. */
export interface OutboundQueueOptions<TMessage> {
    readonly channel: Sender<TMessage>;
    /** Frame length in milliseconds; defaults to {@link QUEUE_FRAME_MS}. */
    readonly frameMs?: number | undefined;
    /** Receives an error thrown by a callback; the queue keeps going either way. */
    readonly onError?: ((error: unknown) => void) | undefined;
    readonly pending: PendingMessages<TMessage>;
    /** Absent when conflation is lossless, so that stream can never fall behind. */
    readonly recovery?: QueueRecovery<TMessage> | undefined;
}

/**
 * Messages waiting for one client, in the order they must go out.
 *
 * A domain implements this to decide what is worth keeping. The queue asks only for the next
 * message and how many are left, so a policy cannot reorder or drop the queue behind the queue's
 * own bookkeeping, and `take` is the single answer to "is anything waiting?".
 */
export interface PendingMessages<TMessage> {
    /** Store one message, replacing or merging when that loses nothing. */
    add(message: TMessage): void;
    /** Drop every pending message; the client is gone or its backlog was replaced. */
    clear(): void;
    readonly size: number;
    /** Remove and hand over the next message, or `undefined` when nothing waits. */
    take(): TMessage | undefined;
}

/**
 * Keeps one client converging after it fell too far behind.
 *
 * The three members belong together: a snapshot built without knowing what the client received
 * would either repeat entries or skip them, so a stream either configures all of them or none.
 * A stream whose conflation is lossless needs no recovery at all, and then it can never drop.
 */
export interface QueueRecovery<TMessage> {
    /** Pending messages above which the client is considered unable to catch up. */
    readonly maxQueuedMessages: number;
    /** Builds the single message that replaces everything the drop removed. */
    readonly resync: () => TMessage;
    /** Observes a message as it is written, never as it is queued. */
    readonly written: (message: TMessage) => void;
}

/**
 * Write one client's pending messages at a display cadence, and stop while it is behind.
 *
 * Two decisions live here instead of in every route: when a write may happen, and what happens to
 * a client that never catches up. Everything else is a policy the domain passes in.
 *
 * While the socket reports `writable: false`, one pass per frame checks the backlog again and
 * writes nothing, so a slow client costs a timer rather than heap. A queue that still passes
 * `maxQueuedMessages` is replaced by one `resync` message on the next pass; the messages queued
 * after that drop are discarded too, because a snapshot built later already contains their effect
 * and replaying them would move the client backwards.
 *
 * `close` and `dispose` both end the queue for good. They differ only in what happens to the
 * messages still waiting: `close` delivers them, `dispose` drops them.
 */
export class OutboundQueue<TMessage> {
    readonly #channel: Sender<TMessage>;
    #disposed = false;
    readonly #frameMs: number;
    readonly #onError: ((error: unknown) => void) | undefined;
    readonly #pending: PendingMessages<TMessage>;
    readonly #recovery: QueueRecovery<TMessage> | undefined;
    #stale = false;
    #timer: NodeJS.Timeout | undefined;

    constructor(options: OutboundQueueOptions<TMessage>) {
        const frameMs = options.frameMs ?? QUEUE_FRAME_MS;
        if (!Number.isFinite(frameMs) || frameMs < 0) {
            throw new RangeError("frameMs must be a non-negative finite number.");
        }
        const maxQueuedMessages = options.recovery?.maxQueuedMessages;
        if (maxQueuedMessages !== undefined && (!Number.isSafeInteger(maxQueuedMessages) || maxQueuedMessages < 1)) {
            throw new RangeError("maxQueuedMessages must be a positive integer.");
        }
        this.#channel = options.channel;
        this.#frameMs = frameMs;
        this.#onError = options.onError;
        this.#pending = options.pending;
        this.#recovery = options.recovery;
    }

    /** Deliver what still waits, then stop for good. A close frame must not overtake it. */
    close(): void {
        this.#cancelTimer();
        this.#writePending();
        this.#stale = false;
        this.#disposed = true;
    }

    /** Drop what still waits, then stop for good; the client is gone. */
    dispose(): void {
        this.#cancelTimer();
        this.#pending.clear();
        this.#stale = false;
        this.#disposed = true;
    }

    /** Queue one message for the next frame, merging it into the pending list when that loses nothing. */
    push(message: TMessage): void {
        if (this.#disposed || this.#stale) {
            return;
        }
        this.#pending.add(message);
        const recovery = this.#recovery;
        if (recovery !== undefined && this.#pending.size > recovery.maxQueuedMessages) {
            this.#pending.clear();
            this.#stale = true;
        }
        this.#request();
    }

    /**
     * Write one message now, without waiting for a frame or for the client.
     *
     * A client that just connected renders from this message, and the queue has nothing ahead of
     * it, so there is nothing to batch it with.
     */
    write(message: TMessage): void {
        if (this.#disposed) {
            return;
        }
        this.#deliver(message);
    }

    #cancelTimer(): void {
        if (this.#timer !== undefined) {
            clearTimeout(this.#timer);
            this.#timer = undefined;
        }
    }

    /** Write one message and report it, so a recovery that tracks the client sees every write. */
    #deliver(message: TMessage): void {
        try {
            this.#recovery?.written(message);
            this.#channel.send(message);
        } catch (error) {
            this.#report(error);
        }
    }

    /** Build and write the message that replaces a dropped backlog; a broken builder must not stop the frame. */
    #deliverResync(recovery: QueueRecovery<TMessage>): void {
        try {
            this.#deliver(recovery.resync());
        } catch (error) {
            this.#report(error);
        }
    }

    /**
     * Whether the socket takes more data.
     *
     * Read through a call because the backlog changes between writes; TypeScript would keep the
     * narrowing of the first read for the rest of the pass.
     */
    #hasRoom(): boolean {
        return this.#channel.writable;
    }

    #pass(): void {
        if (this.#disposed) {
            return;
        }
        if (!this.#hasRoom()) {
            this.#request();
            return;
        }
        if (this.#stale && this.#recovery !== undefined) {
            this.#stale = false;
            this.#deliverResync(this.#recovery);
        }
        while (this.#hasRoom()) {
            const message = this.#pending.take();
            if (message === undefined) {
                break;
            }
            this.#deliver(message);
        }
        if (this.#pending.size > 0) {
            this.#request();
        }
    }

    #report(error: unknown): void {
        try {
            this.#onError?.(error);
        } catch {
            // Nothing can report a reporter that throws.
        }
    }

    #request(): void {
        if (this.#disposed || this.#timer !== undefined) {
            return;
        }
        // The frame timer doubles as the drain poll: while the queue waits for the client, one
        // check per frame is enough to notice that it caught up.
        this.#timer = setTimeout(() => {
            this.#timer = undefined;
            this.#pass();
        }, this.#frameMs);
    }

    /** Write everything that waits, ignoring the backlog: only a closing queue does this. */
    #writePending(): void {
        for (let message = this.#pending.take(); message !== undefined; message = this.#pending.take()) {
            this.#deliver(message);
        }
    }
}
