import type { SessionState } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import { toComposerRuntimePhase } from "./types";

const BASE_STATE: SessionState = {
    autoCompactionEnabled: true,
    contextUsage: null,
    followUpMessages: [],
    followUpMode: "all",
    isCompacting: false,
    isStreaming: false,
    model: {
        contextWindow: 200_000,
        id: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        provider: "anthropic",
        reasoning: true,
    },
    steeringMessages: [],
    steeringMode: "all",
    thinkingLevel: "medium",
};

describe("toComposerRuntimePhase", () => {
    it("returns unavailable when disconnected or missing state, otherwise ready", () => {
        expect(toComposerRuntimePhase(false, BASE_STATE, "Disconnected")).toEqual({
            kind: "unavailable",
            reason: "Disconnected",
        });
        expect(toComposerRuntimePhase(true, null, "Connecting session...")).toEqual({
            kind: "unavailable",
            reason: "Connecting session...",
        });
        expect(toComposerRuntimePhase(true, BASE_STATE, "Disconnected")).toEqual({
            isStreaming: false,
            kind: "ready",
            model: BASE_STATE.model,
            thinkingLevel: "medium",
        });
    });
});
