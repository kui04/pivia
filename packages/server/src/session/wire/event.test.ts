import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { toSessionEvent } from "./event.ts";

const ASSISTANT = fauxAssistantMessage("Hello");

function updateOf(assistantMessageEvent: AssistantMessageEvent): AgentSessionEvent {
    return { assistantMessageEvent, message: ASSISTANT, type: "message_update" };
}

describe("toSessionEvent", () => {
    it("passes the events that no other message carries", () => {
        const start = {
            message: { content: "hi", role: "user" as const, timestamp: 0 },
            type: "message_start" as const,
        };

        expect(toSessionEvent(start)).toEqual(start);
    });

    it("drops the events that another message already describes", () => {
        const manager = SessionManager.inMemory("/repo");
        manager.appendMessage({ content: "hi", role: "user", timestamp: 0 });
        const [entry] = manager.getEntries();
        if (entry === undefined) {
            throw new Error("The fixture session has no entry.");
        }

        expect(toSessionEvent({ entry, type: "entry_appended" })).toBeNull();
        expect(toSessionEvent({ followUp: [], steering: [], type: "queue_update" })).toBeNull();
        expect(toSessionEvent({ level: "high", type: "thinking_level_changed" })).toBeNull();
        expect(toSessionEvent({ name: undefined, type: "session_info_changed" })).toBeNull();
    });

    it("strips the partial message from a streaming update", () => {
        const event = toSessionEvent(
            updateOf({ contentIndex: 0, delta: "lo", partial: ASSISTANT, type: "text_delta" }),
        );

        expect(event).toEqual({
            assistantMessageEvent: { contentIndex: 0, delta: "lo", type: "text_delta" },
            type: "message_update",
            usage: ASSISTANT.usage,
        });
    });

    it("keeps the tool call identity that the start of a call has no delta for", () => {
        const partial = fauxAssistantMessage([fauxToolCall("read", { path: "/repo/a.ts" }, { id: "call-1" })]);

        const event = toSessionEvent(updateOf({ contentIndex: 0, partial, type: "toolcall_start" }));

        expect(event).toEqual({
            assistantMessageEvent: { contentIndex: 0, id: "call-1", toolName: "read", type: "toolcall_start" },
            type: "message_update",
            usage: partial.usage,
        });
    });

    it("passes an update that carries no partial message", () => {
        const done = { message: ASSISTANT, reason: "stop" as const, type: "done" as const };

        expect(toSessionEvent(updateOf(done))).toEqual({
            assistantMessageEvent: done,
            type: "message_update",
            usage: ASSISTANT.usage,
        });
    });
});
