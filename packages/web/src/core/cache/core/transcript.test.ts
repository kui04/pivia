import { describe, expect, it } from "vitest";

import type { CachedSessionEntry, CachedSessionSnapshot, InlineSessionTranscript } from "../types";

import { extractResumeCursor, reduceTranscript } from "./transcript";

function makeEntry(id: string, text = `msg-${id}`, parentId: null | string = null): CachedSessionEntry {
    return {
        id,
        message: {
            content: text,
            role: "user",
            timestamp: 1000,
        },
        parentId,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message",
    };
}

function makeTranscript(
    overrides: {
        readonly entries?: readonly CachedSessionEntry[];
    } & Partial<Omit<InlineSessionTranscript, "entries">> = {},
): InlineSessionTranscript {
    const entries = overrides.entries ?? [];
    return {
        entries: { data: [...entries], mode: "inline" },
        entriesVersion: overrides.entriesVersion ?? "v1",
        leafId: overrides.leafId !== undefined ? overrides.leafId : (entries.at(-1)?.id ?? null),
        mode: overrides.mode ?? "full",
    };
}

describe("extractResumeCursor", () => {
    it("returns null when entries is empty", () => {
        expect(extractResumeCursor("v1", [])).toBeNull();
    });

    it("returns the version paired with the last entry id", () => {
        const entries = [makeEntry("e1"), makeEntry("e2", "second", "e1")];
        expect(extractResumeCursor("v2", entries)).toEqual({
            entriesVersion: "v2",
            since: "e2",
        });
    });
});

describe("reduceTranscript", () => {
    it("replaces state unconditionally when mode is full", () => {
        const e1 = makeEntry("e1");
        const e2 = makeEntry("e2", "next", "e1");
        const existing: CachedSessionSnapshot = {
            cursor: { entriesVersion: "v0", since: "old" },
            entries: [makeEntry("old")],
            entriesVersion: "v0",
            leafId: "old",
            updatedAtMs: 100,
        };

        const result = reduceTranscript(existing, makeTranscript({ entries: [e1, e2], entriesVersion: "v1" }), 200);

        expect(result).toEqual({
            kind: "applied",
            snapshot: {
                cursor: { entriesVersion: "v1", since: "e2" },
                entries: [e1, e2],
                entriesVersion: "v1",
                leafId: "e2",
                updatedAtMs: 200,
            },
        });
    });

    it("produces a null cursor for an empty full transcript", () => {
        const result = reduceTranscript(null, makeTranscript({ entries: [], entriesVersion: "v1", leafId: null }), 50);

        expect(result).toEqual({
            kind: "applied",
            snapshot: {
                cursor: null,
                entries: [],
                entriesVersion: "v1",
                leafId: null,
                updatedAtMs: 50,
            },
        });
    });

    it("returns cursor_mismatch when appended arrives without a base snapshot", () => {
        const result = reduceTranscript(
            null,
            makeTranscript({ entries: [makeEntry("e2")], entriesVersion: "v1", mode: "appended" }),
            100,
        );

        expect(result).toEqual({ kind: "cursor_mismatch", reason: "missing_base" });
    });

    it("returns cursor_mismatch when entriesVersion changed on appended update", () => {
        const base: CachedSessionSnapshot = {
            cursor: { entriesVersion: "v1", since: "e1" },
            entries: [makeEntry("e1")],
            entriesVersion: "v1",
            leafId: "e1",
            updatedAtMs: 100,
        };

        const result = reduceTranscript(
            base,
            makeTranscript({ entries: [makeEntry("e2")], entriesVersion: "v2", mode: "appended" }),
            200,
        );

        expect(result).toEqual({ kind: "cursor_mismatch", reason: "entries_version_changed" });
    });

    it("appends new entries and deduplicates overlaps with base or within the slice", () => {
        const e1 = makeEntry("e1");
        const e2 = makeEntry("e2", "second", "e1");
        const e3 = makeEntry("e3", "third", "e2");
        const base: CachedSessionSnapshot = {
            cursor: { entriesVersion: "v1", since: "e2" },
            entries: [e1, e2],
            entriesVersion: "v1",
            leafId: "e2",
            updatedAtMs: 100,
        };

        const result = reduceTranscript(
            base,
            makeTranscript({
                entries: [makeEntry("e2", "duplicate"), e3, makeEntry("e3", "dup-in-slice")],
                entriesVersion: "v1",
                leafId: "e3",
                mode: "appended",
            }),
            300,
        );

        expect(result).toEqual({
            kind: "applied",
            snapshot: {
                cursor: { entriesVersion: "v1", since: "e3" },
                entries: [e1, e2, e3],
                entriesVersion: "v1",
                leafId: "e3",
                updatedAtMs: 300,
            },
        });
    });

    it("reuses the existing entries array reference when an appended slice adds nothing new", () => {
        const e1 = makeEntry("e1");
        const base: CachedSessionSnapshot = {
            cursor: { entriesVersion: "v1", since: "e1" },
            entries: [e1],
            entriesVersion: "v1",
            leafId: "e1",
            updatedAtMs: 100,
        };

        const result = reduceTranscript(
            base,
            makeTranscript({ entries: [makeEntry("e1")], entriesVersion: "v1", leafId: "e1", mode: "appended" }),
            400,
        );

        expect(result.kind).toBe("applied");
        if (result.kind === "applied") {
            expect(result.snapshot.entries).toBe(base.entries);
            expect(result.snapshot.updatedAtMs).toBe(400);
        }
    });
});
