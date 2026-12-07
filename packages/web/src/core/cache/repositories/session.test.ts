import { describe, expect, it } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import type { CacheBudget, CachedSessionEntry, InlineSessionTranscript, PinnedSessionKey } from "../types";

import { CacheExecutor } from "../storage/executor";
import { sessionEntriesKeyRange } from "../storage/schema";
import { SessionRepository } from "./session";

installFakeIndexedDb();

function makeEntry(id: string, text = `msg-${id}`, parentId: null | string = null): CachedSessionEntry {
    return {
        id,
        message: { content: text, role: "user", timestamp: 1000 },
        parentId,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message",
    };
}

function makeRepo(
    options: {
        readonly budget?: CacheBudget;
        readonly getPinnedSessions?: () => readonly PinnedSessionKey[];
        readonly nowMs?: () => number;
    } = {},
): { readonly executor: CacheExecutor; readonly repo: SessionRepository } {
    const executor = new CacheExecutor({
        budget: options.budget ?? { maxSessions: 10, maxTotalBytes: 100_000 },
        dbName: `test-session-${Math.random().toString(36).slice(2)}`,
        getPinnedSessions: options.getPinnedSessions,
    });
    return {
        executor,
        repo: new SessionRepository(executor, { nowMs: options.nowMs ?? (() => 1000) }),
    };
}

function makeTranscript(
    entries: readonly CachedSessionEntry[],
    options: {
        readonly entriesVersion?: string;
        readonly leafId?: null | string;
        readonly mode?: "appended" | "full";
    } = {},
): InlineSessionTranscript {
    return {
        entries: { data: [...entries], mode: "inline" },
        entriesVersion: options.entriesVersion ?? "v1",
        leafId: options.leafId !== undefined ? options.leafId : (entries.at(-1)?.id ?? null),
        mode: options.mode ?? "full",
    };
}

describe("SessionRepository", () => {
    it("supports O(1) cursor reads, full writes, incremental appends, and version mismatch", async () => {
        let now = 100;
        const { executor, repo } = makeRepo({ nowMs: () => now });

        expect(await repo.readCursor("h1", "s1")).toBeNull();
        expect(await repo.readSession("h1", "s1")).toEqual({ kind: "miss" });

        // Empty session caches with null cursor.
        await repo.applyTranscript(
            "h1",
            "s1",
            makeTranscript([], { entriesVersion: "v1", leafId: null, mode: "full" }),
        );
        expect(await repo.readCursor("h1", "s1")).toBeNull();
        expect(await repo.readSession("h1", "s1")).toEqual({
            kind: "hit",
            value: { cursor: null, entries: [], entriesVersion: "v1", leafId: null, updatedAtMs: 100 },
        });

        // Missing base for appended returns cursor_mismatch.
        expect(
            await repo.applyTranscript("h1", "missing", makeTranscript([makeEntry("e1")], { mode: "appended" })),
        ).toEqual({
            kind: "cursor_mismatch",
            reason: "missing_base",
        });

        const e1 = makeEntry("e1");
        const e2 = makeEntry("e2", "second", "e1");
        now = 200;
        await repo.applyTranscript("h1", "s1", makeTranscript([e1], { entriesVersion: "v1", mode: "full" }));
        expect(await repo.readCursor("h1", "s1")).toEqual({ entriesVersion: "v1", since: "e1" });

        now = 300;
        const appended = await repo.applyTranscript(
            "h1",
            "s1",
            makeTranscript([e1, e2], { entriesVersion: "v1", mode: "appended" }),
        );
        expect(appended).toEqual({
            kind: "applied",
            snapshot: {
                cursor: { entriesVersion: "v1", since: "e2" },
                entries: [e1, e2],
                entriesVersion: "v1",
                leafId: "e2",
                updatedAtMs: 300,
            },
        });

        // Verify stored seq indices are contiguous [0, 1].
        const storedSeqs = await executor.read(["sessionEntries"], async (tx) => {
            const rows = await tx.objectStore("sessionEntries").getAll(sessionEntriesKeyRange("h1", "s1"));
            return rows.map((row) => ({ id: row.entry.id, seq: row.seq }));
        });
        expect(storedSeqs).toEqual({
            kind: "completed",
            value: [
                { id: "e1", seq: 0 },
                { id: "e2", seq: 1 },
            ],
        });

        // Version mismatch returns cursor_mismatch without overwriting cached state.
        expect(
            await repo.applyTranscript(
                "h1",
                "s1",
                makeTranscript([makeEntry("e3")], { entriesVersion: "v2", mode: "appended" }),
            ),
        ).toEqual({ kind: "cursor_mismatch", reason: "entries_version_changed" });
        expect(await repo.readCursor("h1", "s1")).toEqual({ entriesVersion: "v1", since: "e2" });

        executor.close();
    });

    it("serializes concurrent applyTranscript calls per (hostId, sessionId)", async () => {
        const { executor, repo } = makeRepo();

        const p1 = repo.applyTranscript("h1", "s1", makeTranscript([makeEntry("e1")], { mode: "full" }));
        const p2 = repo.applyTranscript("h1", "s1", makeTranscript([makeEntry("e2", "b", "e1")], { mode: "appended" }));
        const p3 = repo.applyTranscript("h1", "s1", makeTranscript([makeEntry("e3", "c", "e2")], { mode: "appended" }));

        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1.kind).toBe("applied");
        expect(r2.kind).toBe("applied");
        expect(r3.kind).toBe("applied");

        const final = await repo.readSession("h1", "s1");
        expect(final.kind).toBe("hit");
        if (final.kind === "hit") {
            expect(final.value.entries.map((entry) => entry.id)).toEqual(["e1", "e2", "e3"]);
        }

        executor.close();
    });

    it("refreshes lastAccessedAtMs on readSession so recently read sessions survive LRU eviction", async () => {
        let now = 10;
        const { executor, repo } = makeRepo({
            budget: { maxSessions: 2, maxTotalBytes: 100_000 },
            nowMs: () => now,
        });

        await repo.applyTranscript("h1", "s1", makeTranscript([makeEntry("a")], { mode: "full" }));
        now = 20;
        await repo.applyTranscript("h1", "s2", makeTranscript([makeEntry("b")], { mode: "full" }));

        // Reading s1 bumps its lastAccessedAtMs to 30, making s2 the oldest session.
        now = 30;
        expect((await repo.readSession("h1", "s1")).kind).toBe("hit");

        now = 40;
        await repo.applyTranscript("h1", "s3", makeTranscript([makeEntry("c")], { mode: "full" }));

        expect((await repo.readSession("h1", "s1")).kind).toBe("hit");
        expect((await repo.readSession("h1", "s2")).kind).toBe("miss");
        expect((await repo.readSession("h1", "s3")).kind).toBe("hit");

        executor.close();
    });

    it("deletes only the targeted session without affecting sibling sessions or hosts", async () => {
        const { executor, repo } = makeRepo();

        await repo.applyTranscript("h1", "s1", makeTranscript([makeEntry("e1")], { mode: "full" }));
        await repo.applyTranscript("h1", "s2", makeTranscript([makeEntry("e2")], { mode: "full" }));
        await repo.applyTranscript("h2", "s1", makeTranscript([makeEntry("e3")], { mode: "full" }));

        await repo.deleteSession("h1", "s1");

        expect(await repo.readSession("h1", "s1")).toEqual({ kind: "miss" });
        expect((await repo.readSession("h1", "s2")).kind).toBe("hit");
        expect((await repo.readSession("h2", "s1")).kind).toBe("hit");

        executor.close();
    });
});
