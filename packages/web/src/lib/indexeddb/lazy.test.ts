import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import type { DatabaseSchema, StoreRecord } from "./types";

import { openIndexedDb } from "./database";
import { createLazyDatabase } from "./lazy";

type Item = { readonly id: string; readonly value: number };

type TestStores = {
    readonly items: StoreRecord<Item, string>;
};

const SCHEMA: DatabaseSchema<TestStores> = {
    name: "pivia.lazy.test",
    stores: { items: { keyPath: "id" } },
    version: 1,
};

async function countItems(factory: IDBFactory): Promise<number> {
    const opened = await openIndexedDb(SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
    if (opened.kind !== "open") {
        throw new Error("Expected an open database.");
    }
    const count = await opened.database.run(["items"], "readonly", async (tx) => tx.store("items").count());
    opened.database.close();
    return count;
}

async function seed(factory: IDBFactory): Promise<void> {
    const opened = await openIndexedDb(SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
    if (opened.kind !== "open") {
        throw new Error("Expected an open database.");
    }
    await opened.database.run(["items"], "readwrite", async (tx) => {
        await tx.store("items").put({ id: "a", value: 1 });
    });
    opened.database.close();
}

describe("createLazyDatabase", () => {
    it("opens lazily and reports the backend", async () => {
        const lazy = createLazyDatabase(SCHEMA, { indexedDB: new IDBFactory(), keyRange: IDBKeyRange });
        expect(await lazy.status()).toEqual({ kind: "indexeddb" });
        const handle = await lazy.open();
        expect(handle).not.toBeNull();
        expect(handle?.closed).toBe(false);
    });

    it("stays in memory after degrade", async () => {
        const lazy = createLazyDatabase(SCHEMA, { indexedDB: new IDBFactory(), keyRange: IDBKeyRange });
        lazy.degrade("quota_exceeded");
        expect(await lazy.status()).toEqual({ kind: "memory", reason: "quota_exceeded" });
        expect(await lazy.open()).toBeNull();
    });

    it("clears a database that the lazy handle never opened", async () => {
        const factory = new IDBFactory();
        await seed(factory);
        const lazy = createLazyDatabase(SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
        await lazy.clearAll();
        expect(await countItems(factory)).toBe(0);
    });

    it("clears a database after the handle degraded to memory", async () => {
        const factory = new IDBFactory();
        await seed(factory);
        const lazy = createLazyDatabase(SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
        lazy.degrade("quota_exceeded");
        await lazy.clearAll();
        expect(await countItems(factory)).toBe(0);
    });

    it("reports unsupported storage as memory", async () => {
        const lazy = createLazyDatabase(SCHEMA, { indexedDB: undefined, keyRange: undefined });
        expect(await lazy.status()).toEqual({ kind: "memory", reason: "unsupported" });
    });

    it("rejects clearAll when the cleanup connection fails", async () => {
        const failing = {
            open: () => {
                throw new Error("denied");
            },
        } as unknown as IDBFactory;
        const lazy = createLazyDatabase(SCHEMA, { indexedDB: failing, keyRange: IDBKeyRange });
        await expect(lazy.clearAll()).rejects.toThrow("IndexedDB cleanup is unavailable");
    });
});
