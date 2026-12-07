import { describe, expect, it, vi } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import type { CacheBudget, CachedSessionEntry, PinnedSessionKey } from "../types";
import type { SessionMetaRecord } from "./schema";

import { CacheExecutor } from "./executor";
import { sessionEntriesKeyRange } from "./schema";

installFakeIndexedDb();

const DEFAULT_BUDGET: CacheBudget = { maxSessions: 10, maxTotalBytes: 10_000 };

function makeEntry(id: string): CachedSessionEntry {
    return {
        id,
        message: { content: "hi", role: "user", timestamp: 1 },
        parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message",
    };
}

function makeExecutor(
    overrides: {
        readonly budget?: CacheBudget;
        readonly dbName?: string;
        readonly getPinnedSessions?: () => readonly PinnedSessionKey[];
    } = {},
): CacheExecutor {
    return new CacheExecutor({
        budget: overrides.budget ?? DEFAULT_BUDGET,
        dbName: overrides.dbName ?? `test-cache-${Math.random().toString(36).slice(2)}`,
        getPinnedSessions: overrides.getPinnedSessions,
    });
}

function makeMeta(hostId: string, sessionId: string, lastAccessedAtMs: number, approxBytes = 100): SessionMetaRecord {
    return {
        approxBytes,
        entriesVersion: "v1",
        entryCount: 1,
        hostId,
        lastAccessedAtMs,
        lastEntryId: "e1",
        leafId: "e1",
        sessionId,
        updatedAtMs: lastAccessedAtMs,
    };
}

async function seedSession(
    executor: CacheExecutor,
    hostId: string,
    sessionId: string,
    lastAccessedAtMs: number,
    approxBytes = 100,
): Promise<void> {
    await executor.write(["sessionMeta", "sessionEntries"], async (tx) => {
        await tx.objectStore("sessionMeta").put(makeMeta(hostId, sessionId, lastAccessedAtMs, approxBytes));
        await tx.objectStore("sessionEntries").put({
            entry: makeEntry("e1"),
            hostId,
            seq: 0,
            sessionId,
        });
    });
}

describe("CacheExecutor", () => {
    it("opens the database, runs upgradeAppCacheDb, and completes writes and reads", async () => {
        const executor = makeExecutor();

        const writeOutcome = await executor.write(["catalogs"], async (tx) => {
            await tx.objectStore("catalogs").put({
                hostId: "h1",
                sessions: [],
                updatedAtMs: 123,
            });
            return "written";
        });
        expect(writeOutcome).toEqual({ kind: "completed", value: "written" });

        const readOutcome = await executor.read(["catalogs"], async (tx) => tx.objectStore("catalogs").get("h1"));
        expect(readOutcome).toEqual({
            kind: "completed",
            value: { hostId: "h1", sessions: [], updatedAtMs: 123 },
        });
        expect(executor.status()).toEqual({ kind: "active" });

        executor.close();
    });

    it("aborts the transaction on callback failure and disables caching", async () => {
        const dbName = `test-abort-${Math.random().toString(36).slice(2)}`;
        const executor = makeExecutor({ dbName });
        await seedSession(executor, "h1", "s1", 10);

        const failedWrite = await executor.write(["catalogs"], async (tx) => {
            await tx.objectStore("catalogs").put({ hostId: "h1", sessions: [], updatedAtMs: 1 });
            throw new Error("boom");
        });
        expect(failedWrite).toEqual({ kind: "disabled" });
        expect(executor.status()).toEqual({ kind: "disabled", reason: "error" });

        const subsequentRead = await executor.read(["catalogs"], async (tx) => tx.objectStore("catalogs").get("h1"));
        expect(subsequentRead).toEqual({ kind: "disabled" });

        // Verify the aborted write left no partial catalog record on disk.
        const verifier = makeExecutor({ dbName });
        const persisted = await verifier.read(["catalogs"], async (tx) => tx.objectStore("catalogs").get("h1"));
        expect(persisted).toEqual({ kind: "completed", value: undefined });
        verifier.close();
    });

    it("clears only the targeted host on clearHost and all hosts on clearAll", async () => {
        const dbName = `test-clear-${Math.random().toString(36).slice(2)}`;
        const executor = makeExecutor({ dbName });

        await executor.write(["catalogs"], async (tx) => {
            await tx.objectStore("catalogs").put({ hostId: "h1", sessions: [], updatedAtMs: 1 });
            await tx.objectStore("catalogs").put({ hostId: "h2", sessions: [], updatedAtMs: 2 });
        });
        await seedSession(executor, "h1", "s1", 10);
        await seedSession(executor, "h2", "s1", 20);

        await executor.clearHost("h1");

        const afterHostClear = await executor.read(["catalogs", "sessionMeta", "sessionEntries"], async (tx) => ({
            h1Catalog: await tx.objectStore("catalogs").get("h1"),
            h1Entries: await tx.objectStore("sessionEntries").getAll(sessionEntriesKeyRange("h1", "s1")),
            h1Meta: await tx.objectStore("sessionMeta").get(["h1", "s1"]),
            h2Catalog: await tx.objectStore("catalogs").get("h2"),
            h2Entries: await tx.objectStore("sessionEntries").getAll(sessionEntriesKeyRange("h2", "s1")),
            h2Meta: await tx.objectStore("sessionMeta").get(["h2", "s1"]),
        }));

        expect(afterHostClear).toEqual({
            kind: "completed",
            value: {
                h1Catalog: undefined,
                h1Entries: [],
                h1Meta: undefined,
                h2Catalog: { hostId: "h2", sessions: [], updatedAtMs: 2 },
                h2Entries: [{ entry: makeEntry("e1"), hostId: "h2", seq: 0, sessionId: "s1" }],
                h2Meta: makeMeta("h2", "s1", 20),
            },
        });

        await executor.clearAll();

        const afterClearAll = await executor.read(["catalogs", "sessionMeta", "sessionEntries"], async (tx) => ({
            catalogs: await tx.objectStore("catalogs").count(),
            entries: await tx.objectStore("sessionEntries").count(),
            meta: await tx.objectStore("sessionMeta").count(),
        }));
        expect(afterClearAll).toEqual({
            kind: "completed",
            value: { catalogs: 0, entries: 0, meta: 0 },
        });

        executor.close();
    });

    it("evicts oldest unpinned sessions to satisfy budget while preserving pinned ones", async () => {
        let pinned: readonly PinnedSessionKey[] = [{ hostId: "h1", sessionId: "s1" }];
        const executor = makeExecutor({
            budget: { maxSessions: 2, maxTotalBytes: 250 },
            getPinnedSessions: () => pinned,
        });

        await seedSession(executor, "h1", "s1", 10, 100);
        await seedSession(executor, "h1", "s2", 20, 100);
        await seedSession(executor, "h1", "s3", 30, 100);

        await executor.evictToBudget();

        const remaining = await executor.read(["sessionMeta", "sessionEntries"], async (tx) => ({
            metaKeys: await tx.objectStore("sessionMeta").getAllKeys(),
            s2Entries: await tx.objectStore("sessionEntries").getAll(sessionEntriesKeyRange("h1", "s2")),
        }));

        expect(remaining).toEqual({
            kind: "completed",
            value: {
                metaKeys: [
                    ["h1", "s1"],
                    ["h1", "s3"],
                ],
                s2Entries: [],
            },
        });

        pinned = [];
        executor.close();
    });

    it("evicts oldest unpinned session and retries once on QuotaExceededError", async () => {
        const executor = makeExecutor();
        await seedSession(executor, "h1", "s1", 10, 100);
        await seedSession(executor, "h1", "s2", 20, 100);

        let attempts = 0;
        const outcome = await executor.write(["catalogs"], async (tx) => {
            attempts += 1;
            if (attempts === 1) {
                const quotaError = new Error("quota full");
                quotaError.name = "QuotaExceededError";
                throw quotaError;
            }
            await tx.objectStore("catalogs").put({ hostId: "h1", sessions: [], updatedAtMs: 99 });
            return "recovered";
        });

        expect(attempts).toBe(2);
        expect(outcome).toEqual({ kind: "completed", value: "recovered" });
        expect(executor.status()).toEqual({ kind: "active" });

        const metaKeys = await executor.read(["sessionMeta"], async (tx) => tx.objectStore("sessionMeta").getAllKeys());
        expect(metaKeys).toEqual({ kind: "completed", value: [["h1", "s2"]] });

        executor.close();
    });

    it("disables caching with quota_exceeded when QuotaExceededError occurs with nothing evictable", async () => {
        const executor = makeExecutor({
            getPinnedSessions: () => [{ hostId: "h1", sessionId: "s1" }],
        });
        await seedSession(executor, "h1", "s1", 10, 100);

        const outcome = await executor.write(["catalogs"], () => {
            const quotaError = new Error("quota full");
            quotaError.name = "QuotaExceededError";
            return Promise.reject(quotaError);
        });

        expect(outcome).toEqual({ kind: "disabled" });
        expect(executor.status()).toEqual({ kind: "disabled", reason: "quota_exceeded" });
    });

    it("disables caching as denied when the browser refuses storage access", async () => {
        vi.stubGlobal("indexedDB", {
            open: () => {
                throw new DOMException("The operation is insecure.", "SecurityError");
            },
        });
        const executor = makeExecutor();

        const outcome = await executor.read(["catalogs"], async (tx) => tx.objectStore("catalogs").get("h1"));
        expect(outcome).toEqual({ kind: "disabled" });
        expect(executor.status()).toEqual({ kind: "disabled", reason: "denied" });
    });

    it("disables caching with unsupported when IndexedDB is missing", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const executor = makeExecutor();

        const outcome = await executor.read(["catalogs"], async (tx) => tx.objectStore("catalogs").get("h1"));
        expect(outcome).toEqual({ kind: "disabled" });
        expect(executor.status()).toEqual({ kind: "disabled", reason: "unsupported" });

        await expect(executor.clearAll()).resolves.toBeUndefined();
    });
});
