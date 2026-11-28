import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import { describe, expect, it } from "vitest";

import { toWireSessionEvent } from "./events.ts";

const USAGE = {
    cacheRead: 0,
    cacheWrite: 0,
    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
    input: 12,
    output: 3,
    totalTokens: 15,
};

const ASSISTANT_MESSAGE = {
    api: "fake",
    content: [{ text: "CUMULATIVE-MESSAGE-MARKER", type: "text" }],
    model: "fake-model",
    provider: "fake",
    role: "assistant",
    stopReason: "stop",
    timestamp: 1,
    usage: USAGE,
};

function asSessionEvent(value: unknown): AgentSessionEvent {
    return value as AgentSessionEvent;
}

function textDeltaEvent(): AgentSessionEvent {
    return asSessionEvent({
        assistantMessageEvent: {
            contentIndex: 0,
            delta: "Hello",
            partial: { ...ASSISTANT_MESSAGE, content: [{ text: "Hello", type: "text" }] },
            type: "text_delta",
        },
        message: ASSISTANT_MESSAGE,
        type: "message_update",
    });
}

describe("toWireSessionEvent", () => {
    it("strips cumulative message and partial snapshots from text deltas", () => {
        const wire = toWireSessionEvent(textDeltaEvent());

        expect(wire).toEqual({
            assistantMessageEvent: { contentIndex: 0, delta: "Hello", type: "text_delta" },
            type: "message_update",
            usage: USAGE,
        });
        expect("message" in wire).toBe(false);
        const serialized = JSON.stringify(wire);
        expect(serialized).not.toContain('"partial"');
        expect(serialized).not.toContain("CUMULATIVE-MESSAGE-MARKER");
    });

    it("keeps constant-size usage and all non-partial delta fields", () => {
        const wire = toWireSessionEvent(
            asSessionEvent({
                assistantMessageEvent: {
                    content: "Hello world",
                    contentIndex: 0,
                    partial: ASSISTANT_MESSAGE,
                    type: "text_end",
                },
                message: ASSISTANT_MESSAGE,
                type: "message_update",
            }),
        );

        if (wire.type !== "message_update") {
            throw new Error("expected a message_update event");
        }
        expect(wire.usage).toEqual(USAGE);
        expect(wire.assistantMessageEvent).toEqual({
            content: "Hello world",
            contentIndex: 0,
            type: "text_end",
        });
    });

    it("extracts the tool call id and name on toolcall_start", () => {
        const partial = {
            ...ASSISTANT_MESSAGE,
            content: [{ arguments: { path: "README.md" }, id: "call_123", name: "read", type: "toolCall" }],
        };
        const wire = toWireSessionEvent(
            asSessionEvent({
                assistantMessageEvent: { contentIndex: 0, partial, type: "toolcall_start" },
                message: { ...partial, content: [...partial.content] },
                type: "message_update",
            }),
        );

        if (wire.type !== "message_update") {
            throw new Error("expected a message_update event");
        }
        expect(wire.assistantMessageEvent).toEqual({
            contentIndex: 0,
            id: "call_123",
            toolName: "read",
            type: "toolcall_start",
        });
        expect(JSON.stringify(wire)).not.toContain('"partial"');
    });

    it("passes other session events through unchanged", () => {
        const event = asSessionEvent({ type: "agent_start" });
        expect(toWireSessionEvent(event)).toBe(event);
    });

    it("rejects message updates that do not describe an assistant message", () => {
        const event = asSessionEvent({
            assistantMessageEvent: { contentIndex: 0, delta: "x", partial: {}, type: "text_delta" },
            message: { content: "hi", role: "user", timestamp: 1 },
            type: "message_update",
        });

        expect(() => toWireSessionEvent(event)).toThrow("not an assistant message");
    });

    it("rejects toolcall_start indexes that do not point at a tool call", () => {
        const partial = { ...ASSISTANT_MESSAGE, content: [{ text: "not a tool call", type: "text" }] };
        const event = asSessionEvent({
            assistantMessageEvent: { contentIndex: 0, partial, type: "toolcall_start" },
            message: partial,
            type: "message_update",
        });

        expect(() => toWireSessionEvent(event)).toThrow("is not a tool call");
    });
});
