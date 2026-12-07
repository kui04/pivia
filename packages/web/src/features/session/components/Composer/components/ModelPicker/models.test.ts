import type { SessionModelInfo, SessionModelOption } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import { filterModels, modelChoiceKey, orderModelsByProvider, resolveSupportedThinkingLevels } from "./models";

const CLAUDE: SessionModelInfo = {
    contextWindow: 200_000,
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
    reasoning: true,
};

const GEMINI: SessionModelInfo = {
    contextWindow: 1_000_000,
    id: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    provider: "google",
    reasoning: true,
};

const GPT: SessionModelInfo = {
    contextWindow: 128_000,
    id: "gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    reasoning: false,
};

describe("model helpers", () => {
    it("orders active model first then sorts remaining models by provider", () => {
        const ordered = orderModelsByProvider([GPT, GEMINI, CLAUDE], modelChoiceKey(GEMINI));
        expect(ordered.map(modelChoiceKey)).toEqual([
            "google/gemini-2.5-pro",
            "anthropic/claude-sonnet-4-5",
            "openai/gpt-4o",
        ]);
        expect(filterModels([GPT, GEMINI, CLAUDE], "anthropic sonnet")).toEqual([CLAUDE]);
    });

    it("resolves supported thinking levels from config options with fallback", () => {
        const options: SessionModelOption[] = [
            { model: CLAUDE, thinkingLevels: ["off", "low", "medium", "high"] },
            { model: GPT, thinkingLevels: ["off"] },
        ];
        expect(resolveSupportedThinkingLevels(options, CLAUDE, "high")).toEqual(["off", "low", "medium", "high"]);
        expect(resolveSupportedThinkingLevels(options, GPT, "off")).toEqual(["off"]);
        expect(resolveSupportedThinkingLevels(options, GEMINI, "medium")).toEqual(["medium"]);
    });
});
