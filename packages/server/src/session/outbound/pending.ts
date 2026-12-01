import type { SessionMessage } from "@pivia/protocol";

import type { PendingMessages } from "../../ws/queue.ts";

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
 * Messages waiting for one session client, merged as far as a display can tell.
 *
 * A model streams text as one update per token, and a client that renders at 60 Hz cannot use more
 * than one update per frame. Two merges are lossless:
 *
 * - consecutive deltas of the same block concatenate into one delta;
 * - consecutive `session:state` messages keep only the last, because each carries the full state.
 *
 * Every other message is appended, so the list keeps the server's order. Merging happens at the
 * tail only, which keeps one delta O(1).
 */
export class SessionPending implements PendingMessages<SessionMessage> {
    get size(): number {
        return this.#messages.length;
    }

    #messages: SessionMessage[] = [];

    add(message: SessionMessage): void {
        const last = this.#messages.at(-1);
        const merged = last === undefined ? null : mergeMessages(last, message);
        if (merged === null) {
            this.#messages.push(message);
        } else {
            this.#messages[this.#messages.length - 1] = merged;
        }
    }

    clear(): void {
        this.#messages = [];
    }

    take(): SessionMessage | undefined {
        return this.#messages.shift();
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
