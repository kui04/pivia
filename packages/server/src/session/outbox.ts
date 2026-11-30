import type { SessionMessage } from "@pivia/protocol";

/** Window that groups queued messages into one frame, matching a 60 Hz display. */
export const OUTBOX_FRAME_MS = 16;

/** Options for {@link SessionOutbox}. */
export interface SessionOutboxOptions {
    /** Frame length in milliseconds; defaults to {@link OUTBOX_FRAME_MS}. */
    readonly frameMs?: number | undefined;
    /** Hands one message to the socket. Must not throw; the caller checks the socket state. */
    readonly send: (message: SessionMessage) => void;
}

/** One increment of a streaming block. */
type Delta = Extract<
    MessageUpdate["assistantMessageEvent"],
    { type: "text_delta" | "thinking_delta" | "toolcall_delta" }
>;

/** One `session:event` message of the protocol. */
type EventMessage = Extract<SessionMessage, { type: "session:event" }>;

/** One streaming update inside a `session:event`. */
type MessageUpdate = Extract<EventMessage["event"], { type: "message_update" }>;

/**
 * Coalesce one frame of outbound messages before they reach the socket.
 *
 * A model streams text as one update per token, and a client that renders at 60 Hz cannot use more
 * than one update per frame. Everything is queued, sent once per frame, and merged into the tail
 * when the merge is lossless:
 *
 * - consecutive deltas of the same block concatenate into one delta;
 * - consecutive `session:state` messages keep only the last, because each carries the full state.
 *
 * Order is preserved: a message that cannot merge is appended after the previous one, so the frame
 * keeps the server's sequence.
 */
export class SessionOutbox {
    #disposed = false;
    readonly #frameMs: number;
    #queue: SessionMessage[] = [];
    readonly #send: (message: SessionMessage) => void;
    #timer: NodeJS.Timeout | undefined;

    constructor(options: SessionOutboxOptions) {
        this.#frameMs = options.frameMs ?? OUTBOX_FRAME_MS;
        this.#send = options.send;
    }

    /** Drop the pending frame without sending it; the socket is gone. Safe to call twice. */
    dispose(): void {
        this.#disposed = true;
        this.#cancelTimer();
        this.#queue = [];
    }

    /** Send everything queued now. A control message uses this to stay ahead of a close. */
    flush(): void {
        this.#cancelTimer();
        const queued = this.#queue;
        this.#queue = [];
        for (const message of queued) {
            this.#send(message);
        }
    }

    /** Queue one message for the next frame, merging it into the tail when that loses nothing. */
    push(message: SessionMessage): void {
        if (this.#disposed) {
            return;
        }
        const last = this.#queue.at(-1);
        const merged = last === undefined ? null : mergeMessages(last, message);
        if (merged === null) {
            this.#queue.push(message);
        } else {
            this.#queue[this.#queue.length - 1] = merged;
        }
        if (this.#timer === undefined) {
            this.#timer = setTimeout(() => {
                this.#timer = undefined;
                this.flush();
            }, this.#frameMs);
        }
    }

    #cancelTimer(): void {
        if (this.#timer !== undefined) {
            clearTimeout(this.#timer);
            this.#timer = undefined;
        }
    }
}

/** True when the update only extends an already started block. */
function isDelta(event: MessageUpdate["assistantMessageEvent"]): event is Delta {
    return event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta";
}

/** Merge `next` into `previous`, or return `null` when the pair must stay separate. */
function mergeMessages(previous: SessionMessage, next: SessionMessage): null | SessionMessage {
    if (previous.type === "session:state" && next.type === "session:state") {
        return next;
    }
    if (previous.type !== "session:event" || next.type !== "session:event") {
        return null;
    }
    const before = previous.event;
    const after = next.event;
    if (before.type !== "message_update" || after.type !== "message_update") {
        return null;
    }
    const first = before.assistantMessageEvent;
    const second = after.assistantMessageEvent;
    if (!isDelta(first) || !isDelta(second)) {
        return null;
    }
    if (first.type !== second.type || first.contentIndex !== second.contentIndex) {
        return null;
    }
    // `after` carries the newer cumulative usage, so only the delta text is joined.
    return {
        event: { ...after, assistantMessageEvent: { ...second, delta: first.delta + second.delta } },
        type: "session:event",
    };
}
