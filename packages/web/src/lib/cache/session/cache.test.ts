import type { SessionPrefixAnchor } from "@pivia/protocol";

import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";

import { makeSessionHeader, makeUserEntry } from "@/test/fixtures";
import { ev, sid } from "@/test/ids";

import { createCacheDatabase } from "../database";
import { createSessionCache, type SessionCacheOptions } from "./cache";

const S1 = sid("s1");
const S2 = sid("s2");
const S3 = sid("s3");
const V3 = ev("3:1.5.2");

function anchor(afterCount: number, afterEntryId: string): SessionPrefixAnchor {
    return { afterCount, afterEntryId, entriesVersion: V3 };
}

function createCache(options: SessionCacheOptions = {}) {
    const database = createCacheDatabase({
        indexedDB: new IDBFactory(),
        keyRange: IDBKeyRange,
    });
    return createSessionCache(database, options);
}

function createFlakyDatabase(real: ReturnType<typeof createCacheDatabase>) {
    let failed = false;
    const degrade = vi.fn();
    const database: ReturnType<typeof createCacheDatabase> = {
        ...real,
        degrade,
        open: async () => {
            const handle = await real.open();
            if (handle === null || failed) {
                return handle;
            }
            failed = true;
            return {
                ...handle,
                run: () => Promise.reject(new DOMException("closed", "InvalidStateError")),
            };
        },
    };
    return { database, degrade };
}

function header(id: string): ReturnType<typeof makeSessionHeader> {
    return makeSessionHeader({ id });
}

describe("createSessionCache", () => {
    it("replaces and loads a transcript", async () => {
        const cache = createCache();
        const entries = [header("s1"), makeUserEntry("e1", null, "hello")];

        expect(await cache.replaceEntries(S1, V3, entries)).toEqual({ kind: "written" });
        const loaded = await cache.get(S1);
        expect(loaded?.entries).toEqual(entries);
        expect(loaded?.meta.entryCount).toBe(2);
        expect(loaded?.meta.lastEntryId).toBe("e1");
    });

    it("appends only onto the exact cached prefix", async () => {
        const cache = createCache();
        await cache.replaceEntries(S1, V3, [header("s1")]);

        expect(await cache.appendEntries(S1, anchor(1, "s1"), [makeUserEntry("e1", null, "one")])).toEqual({
            kind: "written",
        });
        expect(await cache.appendEntries(S1, anchor(1, "s1"), [makeUserEntry("e2", "e1", "two")])).toEqual({
            kind: "skipped-stale",
        });
        expect(await cache.appendEntries(S1, anchor(2, "e1"), [makeUserEntry("e2", "e1", "two")])).toEqual({
            kind: "written",
        });

        expect((await cache.get(S1))?.entries.map((entry) => entry.id)).toEqual(["s1", "e1", "e2"]);
    });

    it("skips an append when the session has no cached prefix", async () => {
        const cache = createCache();
        expect(await cache.appendEntries(S1, anchor(3, "e3"), [makeUserEntry("e4", "e3", "x")])).toEqual({
            kind: "skipped-stale",
        });
    });

    it("rejects an empty or header-mismatched replace", async () => {
        const cache = createCache();
        await expect(cache.replaceEntries(S1, V3, [])).rejects.toThrow(RangeError);
        await expect(cache.replaceEntries(S1, V3, [header("s2")])).rejects.toThrow(TypeError);
    });

    it("skips a stale prefix but accepts a divergent rewrite", async () => {
        const cache = createCache();
        const full = [header("s1"), makeUserEntry("e1", null, "one"), makeUserEntry("e2", "e1", "two")];
        await cache.replaceEntries(S1, V3, full);

        expect(await cache.replaceEntries(S1, V3, full.slice(0, 2))).toEqual({ kind: "skipped-stale" });

        const divergent = [header("s1"), makeUserEntry("e1-alt", null, "rewritten")];
        expect(await cache.replaceEntries(S1, V3, divergent)).toEqual({ kind: "written" });
        expect((await cache.get(S1))?.entries.map((entry) => entry.id)).toEqual(["s1", "e1-alt"]);
    });

    it("accepts a same-length rewrite when an overlapping id differs", async () => {
        const cache = createCache();
        const sessionHeader = header("s1");
        await cache.replaceEntries(S1, V3, [
            sessionHeader,
            makeUserEntry("e1", null, "one"),
            makeUserEntry("e2", "e1", "two"),
        ]);

        const outcome = await cache.replaceEntries(S1, V3, [
            sessionHeader,
            makeUserEntry("e1-alt", null, "alt"),
            makeUserEntry("e2", "e1-alt", "two"),
        ]);

        expect(outcome).toEqual({ kind: "written" });
        expect((await cache.get(S1))?.entries.map((entry) => entry.id)).toEqual(["s1", "e1-alt", "e2"]);
    });

    it("does not commit a write that reaches its transaction after close", async () => {
        const factory = new IDBFactory();
        const real = createCacheDatabase({ indexedDB: factory, keyRange: IDBKeyRange });
        const seed = createSessionCache(real);
        await seed.replaceEntries(S1, V3, [header("s1")]);

        let open = true;
        let generation = 0;
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const delayed: ReturnType<typeof createCacheDatabase> = {
            ...real,
            open: async () => {
                const handle = await real.open();
                if (handle === null) {
                    return null;
                }
                return {
                    ...handle,
                    run: (async (...args: unknown[]) => {
                        await gate;
                        return (handle.run as (...rest: unknown[]) => Promise<unknown>)(...args);
                    }) as typeof handle.run,
                };
            },
        };
        const cache = createSessionCache(delayed, {
            lifecycle: {
                generation: () => generation,
                isOpen: () => open,
            },
        });

        const write = cache.replaceEntries(S1, V3, [header("s1"), makeUserEntry("e1", null, "one")]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        open = false;
        generation += 1;
        release();

        expect(await write).toEqual({ kind: "skipped-stale" });

        const fresh = createSessionCache(createCacheDatabase({ indexedDB: factory, keyRange: IDBKeyRange }));
        expect((await fresh.get(S1))?.entries.map((entry) => entry.id)).toEqual(["s1"]);
    });

    it("reopens and retries once when the connection closes during a read", async () => {
        const real = createCacheDatabase({ indexedDB: new IDBFactory(), keyRange: IDBKeyRange });
        const seed = createSessionCache(real);
        const entries = [header("s1"), makeUserEntry("e1", null, "hello")];
        await seed.replaceEntries(S1, V3, entries);

        const { database, degrade } = createFlakyDatabase(real);
        const cache = createSessionCache(database);

        expect((await cache.get(S1))?.entries).toEqual(entries);
        expect(degrade).not.toHaveBeenCalled();
    });

    it("deletes a cached session", async () => {
        const cache = createCache();
        await cache.replaceEntries(S1, V3, [header("s1")]);
        await cache.delete(S1);
        expect(await cache.get(S1)).toBeNull();
    });

    it("evicts the least-recently-used session", async () => {
        let now = 1_000;
        const cache = createCache({ maxSessions: 2, nowMs: () => now });
        await cache.replaceEntries(S1, V3, [header("s1")]);
        now = 2_000;
        await cache.replaceEntries(S2, V3, [header("s2")]);
        now = 3_000;
        await cache.get(S1);
        now = 4_000;
        await cache.replaceEntries(S3, V3, [header("s3")]);

        expect(await cache.get(S2)).toBeNull();
        expect(await cache.get(S1)).not.toBeNull();
        expect(await cache.get(S3)).not.toBeNull();
    });

    it("keeps protected sessions during eviction", async () => {
        const cache = createCache({ maxSessions: 1, protectedSessionIds: () => [S1] });
        await cache.replaceEntries(S1, V3, [header("s1")]);
        await cache.replaceEntries(S2, V3, [header("s2")]);

        expect(await cache.get(S1)).not.toBeNull();
        expect(await cache.get(S2)).not.toBeNull();
    });

    it("falls back to memory after degrade and keeps appending", async () => {
        const database = createCacheDatabase({ indexedDB: new IDBFactory(), keyRange: IDBKeyRange });
        const cache = createSessionCache(database);
        const entries = [header("s1"), makeUserEntry("e1", null, "hello")];
        await cache.replaceEntries(S1, V3, entries);

        database.degrade("quota_exceeded");

        // The DB-backed replace mirrors the transcript, so reads and appends keep working.
        expect((await cache.get(S1))?.entries).toEqual(entries);
        expect(await cache.appendEntries(S1, anchor(2, "e1"), [makeUserEntry("e2", "e1", "two")])).toEqual({
            kind: "memory-fallback",
            reason: "quota_exceeded",
        });
        expect((await cache.get(S1))?.entries.map((entry) => entry.id)).toEqual(["s1", "e1", "e2"]);
    });

    it("evicts every session except the kept one", async () => {
        const cache = createCache();
        await cache.replaceEntries(S1, V3, [header("s1")]);
        await cache.replaceEntries(S2, V3, [header("s2")]);

        await cache.evictAllExcept(S2);

        expect(await cache.get(S1)).toBeNull();
        expect(await cache.get(S2)).not.toBeNull();
    });

    it("evicts the oldest session by access time", async () => {
        let now = 1;
        const cache = createCache({ nowMs: () => now });
        await cache.replaceEntries(S1, V3, [header("s1")]);
        now = 2;
        await cache.replaceEntries(S2, V3, [header("s2")]);

        expect(await cache.evictOldest(1)).toBe(1);
        expect(await cache.get(S1)).toBeNull();
        expect(await cache.get(S2)).not.toBeNull();
    });
});
