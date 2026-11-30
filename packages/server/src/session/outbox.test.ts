import type { SessionMessage } from "@pivia/protocol";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OUTBOX_FRAME_MS, SessionOutbox } from "./outbox.ts";

const USAGE = {
    cacheRead: 0,
    cacheWrite: 0,
    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
    input: 0,
    output: 0,
    totalTokens: 0,
};

type DeltaType = "text_delta" | "thinking_delta" | "toolcall_delta";

function deltaMessage(delta: string, contentIndex = 0, type: DeltaType = "text_delta"): SessionMessage {
    return {
        event: { assistantMessageEvent: { contentIndex, delta, type }, type: "message_update", usage: USAGE },
        type: "session:event",
    };
}

/** Delta carried by a sent `session:event`, or `null` when the message is another kind. */
function deltaOf(message: SessionMessage | undefined): null | string {
    if (message?.type !== "session:event" || message.event.type !== "message_update") {
        return null;
    }
    const update = message.event.assistantMessageEvent;
    return "delta" in update ? update.delta : null;
}

function stateMessage(autoCompactionEnabled: boolean): SessionMessage {
    return {
        state: {
            autoCompactionEnabled,
            contextUsage: null,
            followUpMessages: [],
            followUpMode: "one-at-a-time",
            isCompacting: false,
            isStreaming: false,
            model: null,
            steeringMessages: [],
            steeringMode: "one-at-a-time",
            thinkingLevel: "off",
        },
        type: "session:state",
    };
}

describe("SessionOutbox", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function createOutbox(): { outbox: SessionOutbox; sent: SessionMessage[] } {
        const sent: SessionMessage[] = [];
        const outbox = new SessionOutbox({
            send: (message) => {
                sent.push(message);
            },
        });
        return { outbox, sent };
    }

    it("holds a message until the frame ends", () => {
        const { outbox, sent } = createOutbox();

        outbox.push(deltaMessage("a"));
        expect(sent).toHaveLength(0);

        vi.advanceTimersByTime(OUTBOX_FRAME_MS);

        expect(sent).toHaveLength(1);
        outbox.dispose();
    });

    it("joins deltas of one block into a single update", () => {
        const { outbox, sent } = createOutbox();

        outbox.push(deltaMessage("a"));
        outbox.push(deltaMessage("b"));
        outbox.push(deltaMessage("c"));
        vi.advanceTimersByTime(OUTBOX_FRAME_MS);

        expect(sent).toHaveLength(1);
        expect(deltaOf(sent[0])).toBe("abc");
        outbox.dispose();
    });

    it("never joins different blocks or different kinds of delta", () => {
        const { outbox, sent } = createOutbox();

        outbox.push(deltaMessage("a", 0, "text_delta"));
        outbox.push(deltaMessage("b", 0, "thinking_delta"));
        outbox.push(deltaMessage("c", 1, "thinking_delta"));
        vi.advanceTimersByTime(OUTBOX_FRAME_MS);

        expect(sent).toHaveLength(3);
        outbox.dispose();
    });

    it("keeps only the last state of a frame, because each one is complete", () => {
        const { outbox, sent } = createOutbox();

        outbox.push(stateMessage(true));
        outbox.push(stateMessage(false));
        vi.advanceTimersByTime(OUTBOX_FRAME_MS);

        expect(sent).toHaveLength(1);
        const last = sent[0];
        expect(last?.type === "session:state" ? last.state.autoCompactionEnabled : null).toBe(false);
        outbox.dispose();
    });

    it("sends the queue on demand without waiting for the frame", () => {
        const { outbox, sent } = createOutbox();

        outbox.push(deltaMessage("a"));
        outbox.flush();
        expect(sent).toHaveLength(1);

        vi.advanceTimersByTime(OUTBOX_FRAME_MS);
        expect(sent).toHaveLength(1);
        outbox.dispose();
    });

    it("drops the pending frame when the socket is gone", () => {
        const { outbox, sent } = createOutbox();

        outbox.push(deltaMessage("a"));
        outbox.dispose();
        vi.advanceTimersByTime(OUTBOX_FRAME_MS);

        expect(sent).toHaveLength(0);
    });
});
