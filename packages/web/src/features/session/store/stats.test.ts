import { describe, expect, it } from "vitest";

import type { CachedSessionEntry } from "@/core/cache";

import { summarizeSessionStats } from "./stats";

const ZERO_COST = { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 };

describe("summarizeSessionStats", () => {
    it("returns zeroes for empty entries", () => {
        expect(summarizeSessionStats([])).toEqual({
            assistantMessages: 0,
            cacheHitRate: null,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0,
            input: 0,
            models: [],
            output: 0,
            promptTokens: 0,
            toolCalls: 0,
            toolResults: 0,
            totalMessages: 0,
            totalTokens: 0,
            uncachedInput: 0,
            userMessages: 0,
        });
    });

    it("aggregates messages, session-wide cache hit rate, and multi-model cost breakdown", () => {
        const entries: readonly CachedSessionEntry[] = [
            {
                id: "u-1",
                message: { content: "Hi", role: "user", timestamp: 1 },
                parentId: null,
                timestamp: "2026-01-01T00:00:01.000Z",
                type: "message",
            },
            {
                id: "a-1",
                message: {
                    api: "anthropic-messages",
                    content: [
                        { arguments: {}, id: "tc-1", name: "read", type: "toolCall" },
                        { text: "Done", type: "text" },
                    ],
                    model: "claude-sonnet-4",
                    provider: "anthropic",
                    responseModel: "claude-sonnet-4-20250514",
                    role: "assistant",
                    stopReason: "toolUse",
                    timestamp: 2,
                    usage: {
                        cacheRead: 700,
                        cacheWrite: 100,
                        cost: { cacheRead: 0.01, cacheWrite: 0.02, input: 0.05, output: 0.12, total: 0.2 },
                        input: 200,
                        output: 50,
                        totalTokens: 1050,
                    },
                },
                parentId: "u-1",
                timestamp: "2026-01-01T00:00:02.000Z",
                type: "message",
            },
            {
                id: "tr-1",
                message: {
                    content: [{ text: "ok", type: "text" }],
                    isError: false,
                    role: "toolResult",
                    timestamp: 3,
                    toolCallId: "tc-1",
                    toolName: "read",
                },
                parentId: "a-1",
                timestamp: "2026-01-01T00:00:03.000Z",
                type: "message",
            },
            {
                id: "a-2",
                message: {
                    api: "openai-responses",
                    content: [{ text: "Summary", type: "text" }],
                    model: "gpt-4o-mini",
                    provider: "openai",
                    role: "assistant",
                    stopReason: "stop",
                    timestamp: 4,
                    usage: {
                        cacheRead: 100,
                        cacheWrite: 0,
                        cost: { cacheRead: 0.005, cacheWrite: 0, input: 0.015, output: 0.03, total: 0.05 },
                        input: 100,
                        output: 25,
                        totalTokens: 225,
                    },
                },
                parentId: "tr-1",
                timestamp: "2026-01-01T00:00:04.000Z",
                type: "message",
            },
            {
                firstKeptEntryId: "a-1",
                id: "cmp-1",
                parentId: "a-2",
                summary: "Compacted",
                timestamp: "2026-01-01T00:00:05.000Z",
                tokensBefore: 1200,
                type: "compaction",
                usage: {
                    ...ZERO_COST,
                    cost: { ...ZERO_COST, input: 0.01, total: 0.01 },
                    input: 40,
                    output: 10,
                    totalTokens: 50,
                },
            },
        ];

        const stats = summarizeSessionStats(entries);
        expect(stats.totalMessages).toBe(4);
        expect(stats.userMessages).toBe(1);
        expect(stats.assistantMessages).toBe(2);
        expect(stats.toolCalls).toBe(1);
        expect(stats.toolResults).toBe(1);
        expect(stats.input).toBe(340);
        expect(stats.cacheRead).toBe(800);
        expect(stats.cacheWrite).toBe(100);
        expect(stats.output).toBe(85);
        expect(stats.promptTokens).toBe(1240);
        expect(stats.uncachedInput).toBe(440);
        expect(stats.totalTokens).toBe(1325);
        expect(stats.cacheHitRate).toBeCloseTo((800 / 1240) * 100);
        expect(stats.cost).toBeCloseTo(0.26);
        expect(stats.models).toEqual([
            { cost: 0.2, key: "anthropic/claude-sonnet-4-20250514", tokens: 1050 },
            { cost: 0.05, key: "openai/gpt-4o-mini", tokens: 225 },
            { cost: 0.01, key: "Tools/summaries", tokens: 50 },
        ]);
    });

    it("accumulates usage entries, toolResult usage, branch_summary usage, and null cacheHitRate without cache hits", () => {
        const entries: readonly CachedSessionEntry[] = [
            {
                fromId: "u-0",
                id: "bs-1",
                parentId: null,
                summary: "Branched",
                timestamp: "2026-01-01T00:00:01.000Z",
                type: "branch_summary",
                usage: {
                    ...ZERO_COST,
                    cost: { ...ZERO_COST, input: 0.02, total: 0.02 },
                    input: 100,
                    output: 20,
                    totalTokens: 120,
                },
            },
            {
                id: "tr-2",
                message: {
                    content: [{ text: "ok", type: "text" }],
                    isError: false,
                    role: "toolResult",
                    timestamp: 2,
                    toolCallId: "tc-2",
                    toolName: "bash",
                    usage: {
                        ...ZERO_COST,
                        cost: { ...ZERO_COST, input: 0.01, total: 0.01 },
                        input: 50,
                        output: 10,
                        totalTokens: 60,
                    },
                },
                parentId: "bs-1",
                timestamp: "2026-01-01T00:00:02.000Z",
                type: "message",
            },
            {
                id: "u-usage",
                kind: "compaction",
                model: "claude-sonnet-4",
                parentId: "tr-2",
                provider: "anthropic",
                timestamp: "2026-01-01T00:00:03.000Z",
                type: "usage",
                usage: {
                    ...ZERO_COST,
                    cost: { ...ZERO_COST, output: 0.04, total: 0.04 },
                    input: 200,
                    output: 40,
                    totalTokens: 240,
                },
            },
        ];

        const stats = summarizeSessionStats(entries);
        expect(stats.promptTokens).toBe(350);
        expect(stats.output).toBe(70);
        expect(stats.cacheHitRate).toBeNull();
        expect(stats.cost).toBeCloseTo(0.07);
        expect(stats.models[0]?.key).toBe("anthropic/claude-sonnet-4");
        expect(stats.models[0]?.cost).toBeCloseTo(0.04);
        expect(stats.models[1]?.key).toBe("Tools/summaries");
        expect(stats.models[1]?.cost).toBeCloseTo(0.03);
    });
});
