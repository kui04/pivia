import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { SessionState } from "@pivia/protocol";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import type { SessionRuntimeEvent } from "../runtime.ts";

import { toSessionMessage } from "./event.ts";

const ASSISTANT = fauxAssistantMessage("Hello");
const SESSION_ID = "session-1";

function fakeState(overrides: Partial<SessionState> = {}): SessionState {
    return {
        autoCompactionEnabled: true,
        contextUsage: null,
        followUpMessages: [],
        followUpMode: "one-at-a-time",
        isCompacting: false,
        isStreaming: false,
        model: null,
        steeringMessages: [],
        steeringMode: "one-at-a-time",
        thinkingLevel: "off",
        ...overrides,
    };
}

function updateOf(assistantMessageEvent: AssistantMessageEvent): SessionRuntimeEvent {
    return {
        event: { assistantMessageEvent, message: ASSISTANT, type: "message_update" },
        type: "agent",
    };
}

describe("toSessionMessage", () => {
    it("maps the transcript, the state, and the extension lane", () => {
        const transcript = {
            entries: { data: [], mode: "inline" as const },
            entriesVersion: "1:1.7.0",
            leafId: null,
            mode: "full" as const,
        };
        const state = fakeState({ isStreaming: true });
        const request = {
            id: "ui-1",
            message: "saved",
            method: "notify" as const,
            type: "extension_ui_request" as const,
        };

        expect(toSessionMessage(SESSION_ID, { transcript, type: "transcript" })).toEqual({
            sessionId: SESSION_ID,
            transcript,
            type: "session:transcript",
        });
        expect(toSessionMessage(SESSION_ID, { state, type: "state" })).toEqual({
            sessionId: SESSION_ID,
            state,
            type: "session:state",
        });
        expect(toSessionMessage(SESSION_ID, { request, type: "ui-request" })).toEqual({
            request,
            sessionId: SESSION_ID,
            type: "session:ui-request",
        });
        expect(toSessionMessage(SESSION_ID, { id: "ui-1", type: "ui-resolved" })).toEqual({
            id: "ui-1",
            sessionId: SESSION_ID,
            type: "session:ui-resolved",
        });
        expect(toSessionMessage(SESSION_ID, { sessionId: "next", type: "replaced" })).toEqual({
            nextSessionId: "next",
            sessionId: SESSION_ID,
            type: "session:replaced",
        });
    });

    it("reports an extension failure without its stack", () => {
        const event: SessionRuntimeEvent = {
            error: { error: "boom", event: "tool_call", extensionPath: "/repo/ext.ts" },
            type: "extension-error",
        };

        expect(toSessionMessage(SESSION_ID, event)).toEqual({
            error: { error: "boom", event: "tool_call", extensionPath: "/repo/ext.ts" },
            sessionId: SESSION_ID,
            type: "session:extension-error",
        });
    });

    it("turns a release into a session:closed message", () => {
        expect(toSessionMessage(SESSION_ID, { type: "closed" })).toEqual({
            message: "The session was closed.",
            sessionId: SESSION_ID,
            type: "session:closed",
        });
    });

    it("passes the events that no other message carries", () => {
        const start = {
            message: { content: "hi", role: "user" as const, timestamp: 0 },
            type: "message_start" as const,
        };

        expect(toSessionMessage(SESSION_ID, { event: start, type: "agent" })).toEqual({
            event: start,
            sessionId: SESSION_ID,
            type: "session:event",
        });
    });

    it("drops the events that another message already describes", () => {
        const manager = SessionManager.inMemory("/repo");
        manager.appendMessage({ content: "hi", role: "user", timestamp: 0 });
        const [entry] = manager.getEntries();
        if (entry === undefined) {
            throw new Error("The fixture session has no entry.");
        }

        expect(toSessionMessage(SESSION_ID, { event: { entry, type: "entry_appended" }, type: "agent" })).toBeNull();
        expect(
            toSessionMessage(SESSION_ID, {
                event: { followUp: [], steering: [], type: "queue_update" },
                type: "agent",
            }),
        ).toBeNull();
        expect(
            toSessionMessage(SESSION_ID, { event: { level: "high", type: "thinking_level_changed" }, type: "agent" }),
        ).toBeNull();
        expect(
            toSessionMessage(SESSION_ID, { event: { name: undefined, type: "session_info_changed" }, type: "agent" }),
        ).toBeNull();
    });

    it("strips the partial message from a streaming update", () => {
        const message = toSessionMessage(
            SESSION_ID,
            updateOf({ contentIndex: 0, delta: "lo", partial: ASSISTANT, type: "text_delta" }),
        );

        expect(message).toEqual({
            event: {
                assistantMessageEvent: { contentIndex: 0, delta: "lo", type: "text_delta" },
                type: "message_update",
                usage: ASSISTANT.usage,
            },
            sessionId: SESSION_ID,
            type: "session:event",
        });
    });

    it("keeps the tool call identity that the start of a call has no delta for", () => {
        const partial = fauxAssistantMessage([fauxToolCall("read", { path: "/repo/a.ts" }, { id: "call-1" })]);

        const message = toSessionMessage(SESSION_ID, updateOf({ contentIndex: 0, partial, type: "toolcall_start" }));

        expect(message).toEqual({
            event: {
                assistantMessageEvent: { contentIndex: 0, id: "call-1", toolName: "read", type: "toolcall_start" },
                type: "message_update",
                usage: partial.usage,
            },
            sessionId: SESSION_ID,
            type: "session:event",
        });
    });

    it("passes an update that carries no partial message", () => {
        const done = { message: ASSISTANT, reason: "stop" as const, type: "done" as const };

        expect(toSessionMessage(SESSION_ID, updateOf(done))).toEqual({
            event: { assistantMessageEvent: done, type: "message_update", usage: ASSISTANT.usage },
            sessionId: SESSION_ID,
            type: "session:event",
        });
    });
});
