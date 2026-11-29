import type { RpcCommand, RpcExtensionUIResponse } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";

import { Value } from "typebox/value";
import { describe, expect, expectTypeOf, it } from "vitest";

import type {
    PromptDisposition,
    QueuedInputDisposition,
    SessionCommand,
    SessionCommandResponse,
    SessionUiResponse,
} from "./commands.ts";

import {
    PromptDispositionSchema,
    QueuedInputDispositionSchema,
    SessionCommandResponseSchema,
    SessionCommandSchema,
    SessionUiResponseSchema,
} from "./commands.ts";

type CommandFromSchema = Static<typeof SessionCommandSchema>;
type CommandResponseFromSchema = Static<typeof SessionCommandResponseSchema>;
type PromptDispositionFromSchema = Static<typeof PromptDispositionSchema>;
type QueuedInputDispositionFromSchema = Static<typeof QueuedInputDispositionSchema>;
type UiResponseFromSchema = Static<typeof SessionUiResponseSchema>;

describe("session command protocol", () => {
    it("keeps the command schema and its SDK-derived type identical", () => {
        expectTypeOf<CommandFromSchema>().toExtend<SessionCommand>();
        expectTypeOf<SessionCommand>().toExtend<CommandFromSchema>();
        expectTypeOf<SessionCommand>().toExtend<RpcCommand>();
    });

    it("keeps the response schema and its type identical", () => {
        expectTypeOf<CommandResponseFromSchema>().toExtend<SessionCommandResponse>();
        expectTypeOf<SessionCommandResponse>().toExtend<CommandResponseFromSchema>();
    });

    it("keeps the dispositions tied to the SDK RPC response", () => {
        expectTypeOf<PromptDispositionFromSchema>().toExtend<PromptDisposition>();
        expectTypeOf<PromptDisposition>().toExtend<PromptDispositionFromSchema>();
        expectTypeOf<QueuedInputDispositionFromSchema>().toExtend<QueuedInputDisposition>();
        expectTypeOf<QueuedInputDisposition>().toExtend<QueuedInputDispositionFromSchema>();
    });

    it("keeps the UI response schema and its SDK type identical", () => {
        expectTypeOf<UiResponseFromSchema>().toExtend<SessionUiResponse>();
        expectTypeOf<SessionUiResponse>().toExtend<UiResponseFromSchema>();
        expectTypeOf<SessionUiResponse>().toExtend<RpcExtensionUIResponse>();
    });

    it("accepts every command variant", () => {
        const commands = [
            { type: "abort" },
            { type: "clear_queue" },
            { customInstructions: "keep diffs", type: "compact" },
            { images: [], message: "then this", type: "follow_up" },
            { images: [], message: "hello", streamingBehavior: "steer", type: "prompt" },
            { modelId: "claude", provider: "anthropic", type: "set_model" },
            { name: "fix tests", type: "set_session_name" },
            { level: "high", type: "set_thinking_level" },
            { message: "stop that", type: "steer" },
        ];

        for (const command of commands) {
            expect(Value.Check(SessionCommandSchema, command)).toBe(true);
        }
    });

    it("rejects an unknown field, an empty prompt, a blank name, and an unknown level", () => {
        expect(Value.Check(SessionCommandSchema, { extra: 1, type: "abort" })).toBe(false);
        expect(Value.Check(SessionCommandSchema, { message: "", type: "prompt" })).toBe(false);
        expect(Value.Check(SessionCommandSchema, { name: "   ", type: "set_session_name" })).toBe(false);
        expect(Value.Check(SessionCommandSchema, { level: "ultra", type: "set_thinking_level" })).toBe(false);
    });

    it("accepts every response variant", () => {
        const responses = [
            { type: "abort" },
            { followUp: [], steering: ["a"], type: "clear_queue" },
            { type: "compact" },
            { disposition: "queued", type: "follow_up" },
            { disposition: "started", type: "prompt" },
            {
                model: { contextWindow: 1, id: "m", name: "M", provider: "p", reasoning: false },
                type: "set_model",
            },
            { type: "set_session_name" },
            { type: "set_thinking_level" },
            { disposition: "handled", type: "steer" },
        ];

        for (const response of responses) {
            expect(Value.Check(SessionCommandResponseSchema, response)).toBe(true);
        }
    });

    it("keeps the disposition schemas closed", () => {
        expect(Value.Check(PromptDispositionSchema, "started")).toBe(true);
        expect(Value.Check(PromptDispositionSchema, "queued")).toBe(true);
        expect(Value.Check(PromptDispositionSchema, "handled")).toBe(true);
        expect(Value.Check(PromptDispositionSchema, "ignored")).toBe(false);
        expect(Value.Check(QueuedInputDispositionSchema, "queued")).toBe(true);
        expect(Value.Check(QueuedInputDispositionSchema, "started")).toBe(false);
    });

    it("accepts every UI response variant", () => {
        const responses = [
            { id: "d1", type: "extension_ui_response", value: "a" },
            { confirmed: true, id: "d1", type: "extension_ui_response" },
            { cancelled: true, id: "d1", type: "extension_ui_response" },
        ];

        for (const response of responses) {
            expect(Value.Check(SessionUiResponseSchema, response)).toBe(true);
        }
    });
});
