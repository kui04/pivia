import type { Api, Model } from "@earendil-works/pi-ai";

import { SessionStateSchema } from "@pivia/protocol";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import type { SessionStateInput } from "./state.ts";

import { toSessionModelInfo, toSessionState } from "./state.ts";

const MODEL: Model<Api> = {
    api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    contextWindow: 200_000,
    cost: { cacheRead: 0.3, cacheWrite: 3.75, input: 3, output: 15 },
    headers: { "x-api-key": "secret" },
    id: "claude-sonnet-4",
    input: ["text", "image"],
    maxTokens: 16_384,
    name: "Claude Sonnet 4",
    provider: "anthropic",
    reasoning: true,
};

function state(overrides: Partial<SessionStateInput> = {}) {
    return toSessionState({
        autoCompactionEnabled: true,
        contextUsage: { contextWindow: 200_000, percent: 30, tokens: 60_000 },
        followUpMessages: ["after this"],
        followUpMode: "one-at-a-time",
        isCompacting: false,
        isStreaming: true,
        model: MODEL,
        steeringMessages: ["change direction"],
        steeringMode: "all",
        thinkingLevel: "medium",
        ...overrides,
    });
}

describe("toSessionState", () => {
    it("carries the SDK state onto the wire shape", () => {
        expect(state()).toEqual({
            autoCompactionEnabled: true,
            contextUsage: { contextWindow: 200_000, percent: 30, tokens: 60_000 },
            followUpMessages: ["after this"],
            followUpMode: "one-at-a-time",
            isCompacting: false,
            isStreaming: true,
            model: {
                contextWindow: 200_000,
                id: "claude-sonnet-4",
                name: "Claude Sonnet 4",
                provider: "anthropic",
                reasoning: true,
            },
            steeringMessages: ["change direction"],
            steeringMode: "all",
            thinkingLevel: "medium",
        });
    });

    it("reports a missing model and a missing estimate as null instead of omitting them", () => {
        const result = state({ contextUsage: undefined, model: undefined });

        expect(result.model).toBeNull();
        expect(result.contextUsage).toBeNull();
    });

    it("keeps host details of the model on the server", () => {
        const result = state();

        expect(result.model).not.toHaveProperty("baseUrl");
        expect(result.model).not.toHaveProperty("cost");
        expect(result.model).not.toHaveProperty("headers");
        expect(result.model).not.toHaveProperty("api");
    });

    it("projects a model on its own", () => {
        expect(toSessionModelInfo(MODEL)).toEqual({
            contextWindow: 200_000,
            id: "claude-sonnet-4",
            name: "Claude Sonnet 4",
            provider: "anthropic",
            reasoning: true,
        });
    });

    it("copies the queue lists so a later SDK update cannot change a sent state", () => {
        const steeringMessages = ["first"];
        const followUpMessages: string[] = [];
        const result = state({ followUpMessages, steeringMessages });

        steeringMessages.push("second");
        followUpMessages.push("later");

        expect(result.steeringMessages).toEqual(["first"]);
        expect(result.followUpMessages).toEqual([]);
    });

    it("always produces a value that satisfies the wire schema", () => {
        expect(Value.Check(SessionStateSchema, state())).toBe(true);
        expect(Value.Check(SessionStateSchema, state({ contextUsage: undefined, model: undefined }))).toBe(true);
    });
});
