import type { SessionSummary } from "@pivia/protocol";

import { describe, expect, it, vi } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import { AppCache, type CachedSessionEntry, type InlineSessionTranscript, type PinnedSessionKey } from "./index";

installFakeIndexedDb();

function makeEntry(id: string): CachedSessionEntry {
    return {
        id,
        message: { content: `text-${id}`, role: "user", timestamp: 1000 },
        parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message",
    };
}

function makeFullTranscript(id: string): InlineSessionTranscript {
    return {
        entries: { data: [makeEntry(id)], mode: "inline" },
        entriesVersion: "v1",
        leafId: id,
        mode: "full",
    };
}

function makeSummary(id: string): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 1000,
        cwd: "/repo",
        firstMessage: `msg-${id}`,
        id,
        name: null,
        runtimeState: "idle",
    };
}

describe("AppCache", () => {
    it("isolates hosts, protects pinned sessions on budget eviction, and supports clearHost and clearAll", async () => {
        let now = 100;
        const pinned: PinnedSessionKey[] = [{ hostId: "host-a", sessionId: "s1" }];
        const cache = new AppCache({
            budget: { maxSessions: 2, maxTotalBytes: 100_000 },
            dbName: `test-app-cache-${Math.random().toString(36).slice(2)}`,
            getPinnedSessions: () => pinned,
            nowMs: () => now,
        });

        await cache.catalog.replaceSnapshot("host-a", { sessions: [makeSummary("s1")], updatedAtMs: 10 });
        await cache.catalog.replaceSnapshot("host-b", { sessions: [makeSummary("s2")], updatedAtMs: 20 });

        await cache.sessions.applyTranscript("host-a", "s1", makeFullTranscript("e1"));
        now = 200;
        await cache.sessions.applyTranscript("host-a", "s2", makeFullTranscript("e2"));
        now = 300;
        // Budget is 2 sessions; s1 is pinned so s2 must be evicted when host-b/s3 is added.
        await cache.sessions.applyTranscript("host-b", "s3", makeFullTranscript("e3"));

        expect((await cache.sessions.readSession("host-a", "s1")).kind).toBe("hit");
        expect((await cache.sessions.readSession("host-a", "s2")).kind).toBe("miss");
        expect((await cache.sessions.readSession("host-b", "s3")).kind).toBe("hit");

        // Clearing host-a keeps host-b catalog and sessions intact.
        await cache.clearHost("host-a");
        expect(await cache.catalog.read("host-a")).toEqual({ kind: "miss" });
        expect(await cache.sessions.readSession("host-a", "s1")).toEqual({ kind: "miss" });
        expect((await cache.catalog.read("host-b")).kind).toBe("hit");
        expect((await cache.sessions.readSession("host-b", "s3")).kind).toBe("hit");

        // Clearing everything wipes host-b as well.
        await cache.clearAll();
        expect(await cache.catalog.read("host-b")).toEqual({ kind: "miss" });
        expect(await cache.sessions.readSession("host-b", "s3")).toEqual({ kind: "miss" });
        expect(cache.status()).toEqual({ kind: "active" });
    });

    it("degrades cleanly to disabled no-op when IndexedDB is unavailable", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const cache = new AppCache({
            dbName: `test-disabled-${Math.random().toString(36).slice(2)}`,
            nowMs: () => 50,
        });

        expect(await cache.catalog.read("host-a")).toEqual({ kind: "miss" });
        expect(cache.status()).toEqual({ kind: "disabled", reason: "unsupported" });

        // Full transcripts still reduce cleanly for the caller even when disk caching is disabled.
        const applied = await cache.sessions.applyTranscript("host-a", "s1", makeFullTranscript("e1"));
        expect(applied.kind).toBe("applied");
        expect(await cache.sessions.readCursor("host-a", "s1")).toBeNull();
        expect(await cache.sessions.readSession("host-a", "s1")).toEqual({ kind: "miss" });
        await expect(cache.clearAll()).resolves.toBeUndefined();
    });
});
