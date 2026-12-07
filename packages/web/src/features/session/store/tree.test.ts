import { describe, expect, it } from "vitest";

import type { CachedSessionEntry } from "@/core/cache";

import { buildSessionTreeLayout } from "./tree";

const SAMPLE_ENTRIES: readonly CachedSessionEntry[] = [
    {
        id: "u-1",
        message: { content: "Investigate auth 401 bug", role: "user", timestamp: 1 },
        parentId: null,
        timestamp: "2026-01-01T10:00:00.000Z",
        type: "message",
    },
    {
        id: "tr-1",
        message: {
            content: [{ text: "Read auth.ts", type: "text" }],
            isError: false,
            role: "toolResult",
            timestamp: 2,
            toolCallId: "tc-1",
            toolName: "read",
        },
        parentId: "u-1",
        timestamp: "2026-01-01T10:00:10.000Z",
        type: "message",
    },
    {
        id: "a-1",
        message: {
            api: "anthropic-messages",
            content: [{ text: "Found token refresh race", type: "text" }],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "stop",
            timestamp: 3,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
                input: 10,
                output: 10,
                totalTokens: 20,
            },
        },
        parentId: "tr-1",
        timestamp: "2026-01-01T10:00:20.000Z",
        type: "message",
    },
    {
        id: "u-side",
        message: { content: "Try in-memory lock", role: "user", timestamp: 4 },
        parentId: "a-1",
        timestamp: "2026-01-01T10:01:00.000Z",
        type: "message",
    },
    {
        id: "a-side-err",
        message: {
            api: "anthropic-messages",
            content: [],
            errorMessage: "Aborted non-idempotent request",
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "aborted",
            timestamp: 5,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
                input: 10,
                output: 0,
                totalTokens: 10,
            },
        },
        parentId: "u-side",
        timestamp: "2026-01-01T10:01:30.000Z",
        type: "message",
    },
    {
        id: "u-main",
        message: { content: "Switch to Redis lock", role: "user", timestamp: 6 },
        parentId: "a-1",
        timestamp: "2026-01-01T10:02:00.000Z",
        type: "message",
    },
    {
        id: "lbl-1",
        label: "root-cause",
        parentId: "u-main",
        targetId: "a-1",
        timestamp: "2026-01-01T10:02:10.000Z",
        type: "label",
    },
    {
        id: "a-main",
        message: {
            api: "anthropic-messages",
            content: [{ text: "Implemented Redis lock with grace period", type: "text" }],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "stop",
            timestamp: 7,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
                input: 20,
                output: 15,
                totalTokens: 35,
            },
        },
        parentId: "lbl-1",
        timestamp: "2026-01-01T10:02:30.000Z",
        type: "message",
    },
];

describe("buildSessionTreeLayout", () => {
    it("places active branch on lane 0, offsets side branch, and computes fork/clone guards", () => {
        const layout = buildSessionTreeLayout({
            entries: SAMPLE_ENTRIES,
            filter: "default",
            foldedIds: new Set(),
            leafId: "a-main",
            search: "",
        });

        // Bookkeeping label entry is hidden in default mode and attached onto target a-1.
        expect(layout.rows.map((row) => row.entryId)).toEqual([
            "u-1",
            "tr-1",
            "a-1",
            "u-side",
            "a-side-err",
            "u-main",
            "a-main",
        ]);
        expect(layout.maxLane).toBe(1);
        expect(layout.foldableBranchIds).toEqual(["u-side"]);

        const root = layout.rows[0];
        expect(root?.canFork).toBe(false); // first user message has no prior conversation
        expect(root?.canClone).toBe(true);

        const forkHub = layout.rows[2];
        expect(forkHub?.isForkPoint).toBe(true);
        expect(forkHub?.label).toBe("root-cause");

        const sideStart = layout.rows[3];
        expect(sideStart?.lane).toBe(1);
        expect(sideStart?.isBranchStart).toBe(true);
        expect(sideStart?.tone).toBe("branch-1");
        expect(sideStart?.isError).toBe(false);
        expect(sideStart?.canFork).toBe(true);

        const sideError = layout.rows[4];
        expect(sideError?.tone).toBe("branch-1");
        expect(sideError?.isError).toBe(true);

        const leaf = layout.rows[6];
        expect(leaf?.lane).toBe(0);
        expect(leaf?.isCurrentLeaf).toBe(true);
        expect(leaf?.isOnActivePath).toBe(true);
    });

    it("supports folding side branches, filter modes, and #label search", () => {
        const folded = buildSessionTreeLayout({
            entries: SAMPLE_ENTRIES,
            filter: "default",
            foldedIds: new Set(["u-side"]),
            leafId: "a-main",
            search: "",
        });
        expect(folded.rows.map((row) => row.entryId)).toEqual(["u-1", "tr-1", "a-1", "u-side", "u-main", "a-main"]);
        expect(folded.rows.find((row) => row.entryId === "u-side")?.hiddenCount).toBe(1);

        const userOnly = buildSessionTreeLayout({
            entries: SAMPLE_ENTRIES,
            filter: "user-only",
            foldedIds: new Set(),
            leafId: "a-main",
            search: "",
        });
        expect(userOnly.rows.map((row) => row.entryId)).toEqual(["u-1", "u-side", "u-main"]);

        const labeledOnly = buildSessionTreeLayout({
            entries: SAMPLE_ENTRIES,
            filter: "labeled-only",
            foldedIds: new Set(),
            leafId: "a-main",
            search: "#root-cause",
        });
        expect(labeledOnly.rows.map((row) => row.entryId)).toEqual(["a-1"]);
    });

    it("resolves HEAD to nearest visible ancestor when leaf is a bookkeeping entry and hides empty tool-call assistant turns", () => {
        const entries: readonly CachedSessionEntry[] = [
            {
                id: "u-1",
                message: { content: "Check files", role: "user", timestamp: 1 },
                parentId: null,
                timestamp: "2026-01-01T10:00:00.000Z",
                type: "message",
            },
            {
                id: "a-tool-only",
                message: {
                    api: "anthropic-messages",
                    content: [{ arguments: {}, id: "tc-1", name: "read", type: "toolCall" }],
                    model: "claude-sonnet-4",
                    provider: "anthropic",
                    role: "assistant",
                    stopReason: "toolUse",
                    timestamp: 2,
                    usage: {
                        cacheRead: 0,
                        cacheWrite: 0,
                        cost: { cacheRead: 0, cacheWrite: 0, input: 1, output: 1, total: 0.01 },
                        input: 1,
                        output: 1,
                        totalTokens: 2,
                    },
                },
                parentId: "u-1",
                timestamp: "2026-01-01T10:00:05.000Z",
                type: "message",
            },
            {
                id: "a-final",
                message: {
                    api: "anthropic-messages",
                    content: [{ text: "All good", type: "text" }],
                    model: "claude-sonnet-4",
                    provider: "anthropic",
                    role: "assistant",
                    stopReason: "stop",
                    timestamp: 3,
                    usage: {
                        cacheRead: 0,
                        cacheWrite: 0,
                        cost: { cacheRead: 0, cacheWrite: 0, input: 1, output: 1, total: 0.01 },
                        input: 1,
                        output: 1,
                        totalTokens: 2,
                    },
                },
                parentId: "a-tool-only",
                timestamp: "2026-01-01T10:00:10.000Z",
                type: "message",
            },
            {
                id: "lbl-tail",
                label: "done",
                parentId: "a-final",
                targetId: "a-final",
                timestamp: "2026-01-01T10:00:11.000Z",
                type: "label",
            },
        ];

        const layout = buildSessionTreeLayout({
            entries,
            filter: "default",
            foldedIds: new Set(),
            leafId: "lbl-tail",
            search: "",
        });
        expect(layout.rows.map((row) => row.entryId)).toEqual(["u-1", "a-final"]);
        expect(layout.rows[1]?.isCurrentLeaf).toBe(true);
        expect(layout.rows[1]?.label).toBe("done");
        expect(layout.rows[1]?.depth).toBe(1);
    });

    it("guards parent cycles, handles orphans, prevents nested lane collisions, and applies labelOverrides", () => {
        const entries: readonly CachedSessionEntry[] = [
            {
                id: "u-self",
                message: { content: "Root alpha", role: "user", timestamp: 1 },
                parentId: "u-self",
                timestamp: "2026-01-01T10:00:00.000Z",
                type: "message",
            },
            {
                id: "u-b1",
                message: { content: "Branch one", role: "user", timestamp: 2 },
                parentId: "u-self",
                timestamp: "2026-01-01T10:00:10.000Z",
                type: "message",
            },
            {
                id: "u-b1-sub",
                message: { content: "Nested sub-branch", role: "user", timestamp: 3 },
                parentId: "u-b1",
                timestamp: "2026-01-01T10:00:15.000Z",
                type: "message",
            },
            {
                id: "u-b1-cont",
                message: { content: "Branch one main", role: "user", timestamp: 4 },
                parentId: "u-b1",
                timestamp: "2026-01-01T10:00:20.000Z",
                type: "message",
            },
            {
                id: "u-b2",
                message: { content: "Branch two", role: "user", timestamp: 5 },
                parentId: "u-self",
                timestamp: "2026-01-01T10:00:25.000Z",
                type: "message",
            },
            {
                id: "u-orphan",
                message: { content: "Orphan turn", role: "user", timestamp: 6 },
                parentId: "missing-parent",
                timestamp: "2026-01-01T10:00:30.000Z",
                type: "message",
            },
        ];

        const layout = buildSessionTreeLayout({
            entries,
            filter: "default",
            foldedIds: new Set(),
            labelOverrides: new Map([["u-b1", "custom"]]),
            leafId: "u-b2",
            search: "",
        });
        const laneOf = (id: string) => layout.rows.find((row) => row.entryId === id)?.lane;
        // Nested sub-branch occupies lane 2 inside u-b1, so earlier sibling must stay clear of it.
        expect(laneOf("u-b1")).toBe(1);
        expect(laneOf("u-b1-sub")).toBe(2);
        expect(laneOf("u-self")).toBe(0);
        expect(laneOf("u-b2")).toBe(0);
        expect(layout.rows.find((row) => row.entryId === "u-b1")?.label).toBe("custom");
        expect(layout.rows.some((row) => row.entryId === "u-orphan")).toBe(true);
    });
});
