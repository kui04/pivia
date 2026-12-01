import type { SessionStreamMessage } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import { SessionPending } from "./pending.ts";

const SESSION_ID = "session";

const USAGE = {
    cacheRead: 0,
    cacheWrite: 0,
    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
    input: 0,
    output: 0,
    totalTokens: 0,
};

type DeltaType = "text_delta" | "thinking_delta" | "toolcall_delta";

function deltaMessage(
    delta: string,
    contentIndex = 0,
    type: DeltaType = "text_delta",
    sessionId = SESSION_ID,
): SessionStreamMessage {
    return {
        event: { assistantMessageEvent: { contentIndex, delta, type }, type: "message_update", usage: USAGE },
        sessionId,
        type: "session:event",
    };
}

/** Delta carried by a sent `session:event`, or `null` when the message is another kind. */
function deltaOf(message: SessionStreamMessage | undefined): null | string {
    if (message?.type !== "session:event" || message.event.type !== "message_update") {
        return null;
    }
    const update = message.event.assistantMessageEvent;
    return "delta" in update ? update.delta : null;
}

/** Everything the pending list hands over, in write order. */
function drain(pending: SessionPending): SessionStreamMessage[] {
    const messages: SessionStreamMessage[] = [];
    for (let message = pending.take(); message !== undefined; message = pending.take()) {
        messages.push(message);
    }
    return messages;
}

function stateMessage(autoCompactionEnabled: boolean, sessionId = SESSION_ID): SessionStreamMessage {
    return {
        sessionId,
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

describe("SessionPending", () => {
    it("joins consecutive deltas of one block into a single update", () => {
        const pending = new SessionPending();

        pending.add(deltaMessage("a"));
        pending.add(deltaMessage("b"));
        pending.add(deltaMessage("c"));

        expect(pending.size).toBe(1);
        const [only] = drain(pending);
        expect(deltaOf(only)).toBe("abc");
        expect(only?.sessionId).toBe(SESSION_ID);
    });

    it("never joins different blocks, different kinds of delta, or different sessions", () => {
        const pending = new SessionPending();

        pending.add(deltaMessage("a", 0, "text_delta"));
        pending.add(deltaMessage("b", 0, "thinking_delta"));
        pending.add(deltaMessage("c", 1, "thinking_delta"));
        pending.add(deltaMessage("d", 1, "thinking_delta", "other-session"));

        expect(pending.size).toBe(4);
    });

    it("keeps only the last state, because each one is complete", () => {
        const pending = new SessionPending();

        pending.add(stateMessage(true));
        pending.add(stateMessage(false));

        expect(pending.size).toBe(1);
        const [only] = drain(pending);
        expect(only?.type === "session:state" ? only.state.autoCompactionEnabled : null).toBe(false);
    });

    it("hands messages over in the order they were added", () => {
        const pending = new SessionPending();

        pending.add(deltaMessage("a", 0));
        pending.add(stateMessage(true));
        pending.add(deltaMessage("b", 1));

        const drained = drain(pending);
        expect(drained.map((message) => message.type)).toEqual(["session:event", "session:state", "session:event"]);
        expect(drain(pending)).toEqual([]);
    });

    it("reports nothing waiting after a clear", () => {
        const pending = new SessionPending();

        pending.add(deltaMessage("a"));
        pending.clear();

        expect(pending.size).toBe(0);
        expect(pending.take()).toBeUndefined();
    });
});
