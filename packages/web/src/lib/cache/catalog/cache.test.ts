import type { CatalogSnapshot } from "@pivia/protocol";

import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { makeCatalogSnapshot, makeSessionSummary } from "@/test/fixtures";

import { createCacheDatabase } from "../database";
import { createCatalogCache } from "./cache";
import { CATALOG_RECORD_KEY, CATALOG_STORE, type CatalogRecord } from "./schema";

function createCache() {
    const database = createCacheDatabase({ indexedDB: new IDBFactory(), keyRange: IDBKeyRange });
    return { cache: createCatalogCache(database), database };
}

describe("createCatalogCache", () => {
    it("writes and reads the workspace catalog", async () => {
        const { cache } = createCache();
        const snapshot = makeCatalogSnapshot({ sessions: [makeSessionSummary("s1")] });

        expect(await cache.get()).toBeNull();
        await cache.put(snapshot);
        expect(await cache.get()).toEqual(snapshot);
    });

    it("keeps a memory mirror after the database degrades", async () => {
        const { cache, database } = createCache();
        const snapshot = makeCatalogSnapshot({ sessions: [makeSessionSummary("s1")] });
        await cache.put(snapshot);

        database.degrade("quota_exceeded");
        expect(await cache.get()).toEqual(snapshot);

        cache.clearMemory();
        expect(await cache.get()).toBeNull();
    });

    it("deletes a corrupt catalog record", async () => {
        const { cache, database } = createCache();
        const db = await database.open();
        if (db === null) {
            throw new Error("Expected an open database.");
        }
        // Test writes a deliberately invalid payload; the parser must reject and remove it.
        const corrupt: CatalogRecord = {
            key: CATALOG_RECORD_KEY,
            value: { sessions: "bad" } as unknown as CatalogSnapshot,
        };
        await db.run([CATALOG_STORE], "readwrite", async (tx) => {
            await tx.store("workspace_catalog").put(corrupt);
        });

        expect(await cache.get()).toBeNull();
        expect(await db.run([CATALOG_STORE], "readonly", async (tx) => tx.store("workspace_catalog").count())).toBe(0);
    });
});
