import type { SessionSnapshot } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import type { CachedSessionEntry } from "@/core/cache";

import type { SessionData } from "../store/types";

import { reduceSessionStreamMessage } from "../store/reducer";
import { projectSessionTranscript } from "./projection";
import { buildTranscript, createTranscriptRowBuilder } from "./transcript";

const ISO_TS = "2026-01-01T00:00:00.000Z";

function assistantEntry(
    id: string,
    parentId: null | string,
    timestamp: number,
    content: Extract<Extract<CachedSessionEntry, { type: "message" }>["message"], { role: "assistant" }>["content"],
    overrides: Partial<
        Extract<Extract<CachedSessionEntry, { type: "message" }>["message"], { role: "assistant" }>
    > = {},
): CachedSessionEntry {
    return {
        id,
        message: {
            api: "anthropic-messages",
            content,
            model: "claude-sonnet-4-5",
            provider: "anthropic",
            role: "assistant",
            stopReason: "stop",
            timestamp,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
                input: 10,
                output: 5,
                totalTokens: 15,
            },
            ...overrides,
        },
        parentId,
        timestamp: ISO_TS,
        type: "message",
    };
}

function makeSessionData(): SessionData {
    const snapshot: SessionSnapshot = {
        config: { models: [], skills: [], slashCommands: [] },
        liveMessage: null,
        pendingUiRequests: [],
        sessionId: "sess-1",
        state: {
            autoCompactionEnabled: true,
            contextUsage: null,
            followUpMessages: [],
            followUpMode: "all",
            isCompacting: false,
            isStreaming: false,
            model: null,
            steeringMessages: [],
            steeringMode: "all",
            thinkingLevel: "off",
        },
        transcript: {
            entries: { data: [], mode: "inline" },
            entriesVersion: "v1",
            leafId: null,
            mode: "full",
        },
        ui: { statuses: [], title: null, widgets: [] },
    };

    const initial: SessionData = {
        attachment: { kind: "attaching" },
        editorText: null,
        extensionError: null,
        notices: [],
        runtime: null,
        sessionId: "sess-1",
        transcript: { kind: "empty" },
    };

    const reduction = reduceSessionStreamMessage(initial, {
        sessionId: "sess-1",
        snapshot,
        type: "session:snapshot",
    });
    return { ...initial, ...reduction.patch };
}

function toolResultEntry(
    id: string,
    parentId: null | string,
    toolCallId: string,
    toolName: string,
    content: Extract<Extract<CachedSessionEntry, { type: "message" }>["message"], { role: "toolResult" }>["content"],
    overrides: Partial<
        Extract<Extract<CachedSessionEntry, { type: "message" }>["message"], { role: "toolResult" }>
    > = {},
): CachedSessionEntry {
    return {
        id,
        message: {
            content,
            isError: false,
            role: "toolResult",
            timestamp: 1050,
            toolCallId,
            toolName,
            ...overrides,
        },
        parentId,
        timestamp: ISO_TS,
        type: "message",
    };
}

function userEntry(id: string, parentId: null | string, timestamp: number, text: string): CachedSessionEntry {
    return {
        id,
        message: { content: text, role: "user", timestamp },
        parentId,
        timestamp: ISO_TS,
        type: "message",
    };
}

describe("projectSessionTranscript", () => {
    it("projects active branch with compaction firstKeptEntryId and context_edit overrides", () => {
        const entries: CachedSessionEntry[] = [
            userEntry("u1", null, 1000, "Old question"),
            userEntry("u_kept", "u1", 1500, "Kept question"),
            {
                firstKeptEntryId: "u_kept",
                id: "c1",
                parentId: "u_kept",
                summary: "Prior context",
                timestamp: ISO_TS,
                tokensBefore: 12_000,
                type: "compaction",
            },
            userEntry("u2", "c1", 2000, "New question"),
            assistantEntry("a2", "u2", 2100, [{ text: "Original answer", type: "text" }]),
            {
                id: "ce1",
                parentId: "a2",
                replacement: { content: "Edited answer" },
                targetId: "a2",
                timestamp: ISO_TS,
                type: "context_edit",
            },
            userEntry("u3", "ce1", 3000, "To be omitted"),
            {
                id: "ce2",
                parentId: "u3",
                replacement: null,
                targetId: "u3",
                timestamp: ISO_TS,
                type: "context_edit",
            },
        ];

        const projected = projectSessionTranscript(entries, { leafId: "ce2" });
        const ids = projected.map((item) => item.entry.id);
        expect(ids).toEqual(["c1", "u_kept", "u2", "a2", "ce1", "ce2"]);
        expect(projected[0]).toMatchObject({ entry: { id: "c1" }, kind: "compaction" });
        expect(projected[3]).toMatchObject({
            editedContent: [{ text: "Edited answer", type: "text" }],
            entry: { id: "a2" },
            kind: "entry",
        });
    });

    it("returns empty items when leafId is null", () => {
        expect(projectSessionTranscript([userEntry("u1", null, 1000, "hi")], { leafId: null })).toEqual([]);
    });
});

describe("buildTranscript & createTranscriptRowBuilder", () => {
    it("projects skills, tool previews, warnings, nested calls, bash items, and merged cache_warm notices", () => {
        const entries: CachedSessionEntry[] = [
            userEntry(
                "u1",
                null,
                1000,
                `<skill name="refactor" location="/skills/refactor.md">\nClean code rules\n</skill>\n\nPlease inspect foo.ts`,
            ),
            assistantEntry(
                "a1",
                "u1",
                1100,
                [
                    { thinking: "Checking file first", type: "thinking" },
                    {
                        arguments: { limit: 10, offset: 5, path: "src/foo.ts" },
                        id: "tc-read",
                        name: "read",
                        type: "toolCall",
                    },
                    { arguments: { path: "src/foo.ts" }, id: "tc-edit", name: "edit", type: "toolCall" },
                ],
                { stopReason: "toolUse" },
            ),
            toolResultEntry(
                "tr-read",
                "a1",
                "tc-read",
                "read",
                [{ text: "export const x = 1;\n\n[Showing lines 5-14 of 40]", type: "text" }],
                { durationMs: 25 },
            ),
            toolResultEntry("tr-edit", "tr-read", "tc-edit", "edit", [{ text: "Updated", type: "text" }], {
                details: { patch: "@@ -1 +1 @@\n-old\n+new" },
                durationMs: 15,
            }),
            assistantEntry("a2", "tr-edit", 1200, [{ text: "Done updating foo.ts", type: "text" }], {
                durationMs: 80,
                stopReason: "stop",
            }),
            {
                id: "w1",
                kind: "cache_warm",
                model: "sonnet",
                note: "auto",
                parentId: "a2",
                provider: "anthropic",
                timestamp: ISO_TS,
                type: "usage",
                usage: {
                    cacheRead: 0,
                    cacheWrite: 10,
                    cost: { cacheRead: 0, cacheWrite: 0.001, input: 0, output: 0, total: 0.001 },
                    input: 0,
                    output: 0,
                    totalTokens: 10,
                },
            },
            {
                id: "w2",
                kind: "cache_warm",
                model: "sonnet",
                note: "auto",
                parentId: "w1",
                provider: "anthropic",
                timestamp: ISO_TS,
                type: "usage",
                usage: {
                    cacheRead: 0,
                    cacheWrite: 10,
                    cost: { cacheRead: 0, cacheWrite: 0.002, input: 0, output: 0, total: 0.002 },
                    input: 0,
                    output: 0,
                    totalTokens: 10,
                },
            },
            {
                id: "b1",
                message: {
                    cancelled: false,
                    command: "pnpm test",
                    excludeFromContext: true,
                    exitCode: 0,
                    output: "\u001b[32mPASS\u001b[39m\n",
                    role: "bashExecution",
                    timestamp: 2000,
                    truncated: false,
                },
                parentId: "w2",
                timestamp: ISO_TS,
                type: "message",
            },
        ];

        const rows = buildTranscript(projectSessionTranscript(entries));
        expect(rows.map((row) => row.kind)).toEqual(["skill", "user", "turn", "notice", "bash"]);

        const turn = rows[2];
        expect(turn?.kind).toBe("turn");
        if (turn?.kind === "turn") {
            expect(turn.finalReply).toBe("Done updating foo.ts");
            expect(turn.steps.map((step) => step.kind)).toEqual(["thinking", "toolCall", "toolCall"]);
            const readStep = turn.steps[1];
            if (readStep?.kind === "toolCall") {
                expect(readStep.summary).toBe("src/foo.ts (lines 5-14)");
                expect(readStep.preview).toEqual({
                    code: "export const x = 1;",
                    kind: "code",
                    language: "ts",
                    startLine: 5,
                });
                expect(readStep.warnings).toEqual([{ kind: "notice", message: "Showing lines 5-14 of 40" }]);
            }
            const editStep = turn.steps[2];
            if (editStep?.kind === "toolCall") {
                expect(editStep.preview).toEqual({ diff: "@@ -1 +1 @@\n-old\n+new", kind: "diff" });
            }
        }

        expect(rows[3]).toEqual({
            id: "notice-w1",
            kind: "notice",
            text: "Cache warmed (auto): $0.003",
        });

        expect(rows[4]).toMatchObject({
            command: "pnpm test",
            excludeFromContext: true,
            kind: "bash",
            output: "PASS\n",
            status: { kind: "succeeded" },
        });
    });

    it("preserves settled row identities during streaming token updates via createTranscriptRowBuilder", () => {
        const builder = createTranscriptRowBuilder();
        const items = projectSessionTranscript([userEntry("u1", null, 1000, "Hello")]);

        const firstRows = builder.build(items, {
            liveMessage: {
                api: "anthropic-messages",
                content: [{ text: "Hel", type: "text" }],
                model: "sonnet",
                provider: "anthropic",
                role: "assistant",
                stopReason: "pending",
                timestamp: 1100,
                usage: {
                    cacheRead: 0,
                    cacheWrite: 0,
                    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
                    input: 0,
                    output: 0,
                    totalTokens: 0,
                },
            },
            runtimeActive: true,
        });

        const secondRows = builder.build(items, {
            liveMessage: {
                api: "anthropic-messages",
                content: [{ text: "Hello!", type: "text" }],
                model: "sonnet",
                provider: "anthropic",
                role: "assistant",
                stopReason: "pending",
                timestamp: 1100,
                usage: {
                    cacheRead: 0,
                    cacheWrite: 0,
                    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
                    input: 0,
                    output: 0,
                    totalTokens: 0,
                },
            },
            runtimeActive: true,
        });

        expect(firstRows[0]).toBe(secondRows[0]);
        expect(secondRows[1]?.kind).toBe("turn");
        if (secondRows[1]?.kind === "turn") {
            expect(secondRows[1].streaming).toBe(true);
            expect(secondRows[1].steps[0]).toMatchObject({ kind: "reply", streaming: true, text: "Hello!" });
        }
    });
});

describe("reduceSessionStreamMessage live tracking", () => {
    it("tracks tool executions, pruning, compaction cancellation, and auto-retry notices", () => {
        let state = makeSessionData();

        state = {
            ...state,
            ...reduceSessionStreamMessage(state, {
                event: {
                    args: { command: "ls" },
                    toolCallId: "tc-1",
                    toolName: "bash",
                    type: "tool_execution_start",
                },
                sessionId: "sess-1",
                type: "session:event",
            }).patch,
        };
        expect(state.runtime?.liveToolExecutions?.["tc-1"]?.kind).toBe("running");

        state = {
            ...state,
            ...reduceSessionStreamMessage(state, {
                event: {
                    durationMs: 42,
                    isError: false,
                    result: { content: [{ text: "ok", type: "text" }] },
                    toolCallId: "tc-1",
                    toolName: "bash",
                    type: "tool_execution_end",
                },
                sessionId: "sess-1",
                type: "session:event",
            }).patch,
        };
        expect(state.runtime?.liveToolExecutions?.["tc-1"]).toMatchObject({ durationMs: 42, kind: "settled" });

        state = {
            ...state,
            ...reduceSessionStreamMessage(state, {
                sessionId: "sess-1",
                transcript: {
                    entries: {
                        data: [toolResultEntry("tr-1", null, "tc-1", "bash", [{ text: "ok", type: "text" }])],
                        mode: "inline",
                    },
                    entriesVersion: "v1",
                    leafId: "tr-1",
                    mode: "appended",
                },
                type: "session:transcript",
            }).patch,
        };
        expect(state.runtime?.liveToolExecutions?.["tc-1"]).toBeUndefined();

        state = {
            ...state,
            ...reduceSessionStreamMessage(state, {
                event: {
                    aborted: true,
                    reason: "manual",
                    result: undefined,
                    type: "compaction_end",
                    willRetry: false,
                },
                sessionId: "sess-1",
                type: "session:event",
            }).patch,
        };
        expect(state.runtime?.activityNotice).toEqual({ message: "Compaction cancelled", tone: "status" });

        state = {
            ...state,
            ...reduceSessionStreamMessage(state, {
                event: {
                    attempt: 2,
                    finalError: "rate limit",
                    success: false,
                    type: "auto_retry_end",
                },
                sessionId: "sess-1",
                type: "session:event",
            }).patch,
        };
        expect(state.runtime?.activityNotice).toEqual({
            message: "Retry failed after 2 attempts: rate limit",
            tone: "error",
        });
    });
});
