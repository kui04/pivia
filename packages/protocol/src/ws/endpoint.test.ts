import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import { WsErrorMessageSchema } from "./base.ts";
import { WsClientMessageSchema, WsServerMessageSchema } from "./endpoint.ts";

const SESSION_ID = "session-1";

const CONFIG = {
    models: [],
    skills: [],
    slashCommands: [],
};

const STATE = {
    autoCompactionEnabled: true,
    contextUsage: null,
    followUpMessages: [],
    followUpMode: "one-at-a-time" as const,
    isCompacting: false,
    isStreaming: false,
    model: null,
    steeringMessages: [],
    steeringMode: "one-at-a-time" as const,
    thinkingLevel: "off" as const,
};

const TRANSCRIPT = {
    entries: { data: [], mode: "inline" as const },
    entriesVersion: "3:1.7.0",
    leafId: null,
    mode: "full" as const,
};

const SNAPSHOT = {
    config: CONFIG,
    liveMessage: null,
    pendingUiRequests: [],
    sessionId: SESSION_ID,
    state: STATE,
    transcript: TRANSCRIPT,
    ui: { statuses: [], title: null, widgets: [] },
};

const SUMMARY = {
    attachedClients: 0,
    createdAtMs: 0,
    cwd: "/repo",
    firstMessage: "hi",
    id: SESSION_ID,
    name: null,
    runtimeState: "idle" as const,
};

describe("multiplexed WebSocket protocol", () => {
    it("accepts every valid client WebSocket message variant", () => {
        const messages = [
            { type: "heartbeat" },
            {
                entriesVersion: "3:1.7.0",
                requestId: "r1",
                sessionId: SESSION_ID,
                since: "e1",
                type: "session:attach",
            },
            { cwd: "/repo", requestId: "r2", type: "session:create" },
            { requestId: "r3", sessionId: SESSION_ID, type: "session:detach" },
            {
                command: { message: "hello", type: "prompt" },
                requestId: "r4",
                sessionId: SESSION_ID,
                type: "session:command",
            },
            {
                requestId: "r5",
                response: { confirmed: true, id: "d1", type: "extension_ui_response" },
                sessionId: SESSION_ID,
                type: "session:ui-response",
            },
        ];

        for (const message of messages) {
            expect(Value.Check(WsClientMessageSchema, message)).toBe(true);
        }
    });

    it("rejects malformed client WebSocket messages", () => {
        expect(Value.Check(WsClientMessageSchema, { extra: true, type: "heartbeat" })).toBe(false);
        expect(
            Value.Check(WsClientMessageSchema, { requestId: "", sessionId: SESSION_ID, type: "session:detach" }),
        ).toBe(false);
        expect(Value.Check(WsClientMessageSchema, { cwd: "", requestId: "r1", type: "session:create" })).toBe(false);
        expect(
            Value.Check(WsClientMessageSchema, { requestId: "r1", sessionId: "../bad", type: "session:attach" }),
        ).toBe(false);
    });

    it("accepts every valid server WebSocket message variant", () => {
        const messages = [
            { type: "heartbeat" },
            { snapshot: { sessions: [SUMMARY], updatedAtMs: 1 }, type: "catalog:snapshot" },
            { session: SUMMARY, type: "catalog:upsert" },
            { id: SESSION_ID, type: "catalog:remove" },
            { requestId: "r1", snapshot: SNAPSHOT, type: "session:attached" },
            { requestId: "r2", snapshot: SNAPSHOT, type: "session:created" },
            { requestId: "r3", sessionId: SESSION_ID, type: "session:detached" },
            {
                requestId: "r4",
                result: { disposition: "started", type: "prompt" },
                sessionId: SESSION_ID,
                type: "session:command-result",
            },
            { requestId: "r5", sessionId: SESSION_ID, type: "session:ui-response-result" },
            { sessionId: SESSION_ID, snapshot: SNAPSHOT, type: "session:snapshot" },
            { nextSessionId: "session-2", sessionId: SESSION_ID, type: "session:replaced" },
            { sessionId: SESSION_ID, transcript: TRANSCRIPT, type: "session:transcript" },
            { sessionId: SESSION_ID, state: STATE, type: "session:state" },
            { event: { type: "agent_end" }, sessionId: SESSION_ID, type: "session:event" },
            {
                request: { id: "d1", message: "saved", method: "notify", type: "extension_ui_request" },
                sessionId: SESSION_ID,
                type: "session:ui-request",
            },
            { id: "d1", sessionId: SESSION_ID, type: "session:ui-resolved" },
            {
                error: { error: "boom", event: "tool_call", extensionPath: "/ext.ts" },
                sessionId: SESSION_ID,
                type: "session:extension-error",
            },
            { message: "The session was closed.", sessionId: SESSION_ID, type: "session:closed" },
            { code: "not_attached", message: "The session is not attached.", requestId: "r4", type: "ws:error" },
            { code: "invalid_request", message: "Invalid JSON.", type: "ws:error" },
        ];

        for (const message of messages) {
            expect(Value.Check(WsServerMessageSchema, message)).toBe(true);
        }
    });

    it("rejects unknown ws:error codes and extra fields", () => {
        expect(Value.Check(WsErrorMessageSchema, { code: "unknown", message: "bad", type: "ws:error" })).toBe(false);
        expect(
            Value.Check(WsErrorMessageSchema, {
                code: "rejected",
                extra: 1,
                message: "bad",
                type: "ws:error",
            }),
        ).toBe(false);
        expect(Value.Check(WsServerMessageSchema, { message: "bad", type: "session:closed" })).toBe(false);
    });
});
