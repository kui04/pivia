import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { makeCatalogSnapshot, makeSessionHeader, makeSessionSummary } from "@/test/fixtures";
import { ev, sid } from "@/test/ids";

import { createAppCache } from "./app-cache";

describe("createAppCache", () => {
    it("reports status and clears through the composition root", async () => {
        const cache = createAppCache({ indexedDB: new IDBFactory(), keyRange: IDBKeyRange });
        expect(await cache.getStatus()).toEqual({ kind: "indexeddb" });

        await cache.sessions.replaceEntries(sid("s1"), ev("3:1.5.2"), [makeSessionHeader({ id: "s1" })]);
        await cache.clearAll();

        expect(await cache.sessions.get(sid("s1"))).toBeNull();
    });

    it("blocks reads and writes after clearAll", async () => {
        const factory = new IDBFactory();
        const cache = createAppCache({ indexedDB: factory, keyRange: IDBKeyRange });
        await cache.sessions.replaceEntries(sid("s1"), ev("3:1.5.2"), [makeSessionHeader({ id: "s1" })]);
        await cache.catalog.put(makeCatalogSnapshot({ sessions: [makeSessionSummary("s1")] }));

        await cache.clearAll();

        expect(await cache.sessions.get(sid("s1"))).toBeNull();
        expect(await cache.catalog.get()).toBeNull();
        expect(
            await cache.sessions.replaceEntries(sid("s2"), ev("3:1.5.2"), [makeSessionHeader({ id: "s2" })]),
        ).toEqual({ kind: "skipped-stale" });
        await cache.catalog.put(makeCatalogSnapshot({ sessions: [makeSessionSummary("s2")] }));

        const fresh = createAppCache({ indexedDB: factory, keyRange: IDBKeyRange });
        expect(await fresh.sessions.get(sid("s2"))).toBeNull();
        expect(await fresh.catalog.get()).toBeNull();
    });
});
