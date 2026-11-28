import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import type { DatabaseSchema, StoreRecord } from "./types";

import { openIndexedDb } from "./database";
import { isInvalidStateError, isQuotaExceededError } from "./requests";

type Item = { readonly id: string; readonly value: number };

type TestStores = {
    readonly items: StoreRecord<Item, string>;
};

const SCHEMA: DatabaseSchema<TestStores> = {
    name: "pivia.indexeddb.test",
    stores: { items: { keyPath: "id" } },
    version: 1,
};

async function openTestDatabase(factory = new IDBFactory()) {
    const result = await openIndexedDb(SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
    if (result.kind !== "open") {
        throw new Error(`Expected an open database, got ${result.reason}`);
    }
    return result.database;
}

describe("openIndexedDb", () => {
    it("creates the schema and reads and writes typed rows", async () => {
        const db = await openTestDatabase();
        await db.run(["items"], "readwrite", async (tx) => {
            await tx.store("items").put({ id: "a", value: 1 });
        });
        expect(await db.run(["items"], "readonly", async (tx) => tx.store("items").get("a"))).toEqual({
            id: "a",
            value: 1,
        });
        expect(await db.run(["items"], "readonly", async (tx) => tx.store("items").count())).toBe(1);
        await db.run(["items"], "readwrite", async (tx) => tx.store("items").delete("a"));
        expect(await db.run(["items"], "readonly", async (tx) => tx.store("items").count())).toBe(0);
    });

    it("aborts a transaction when the callback throws", async () => {
        const db = await openTestDatabase();
        await expect(
            db.run(["items"], "readwrite", async (tx) => {
                await tx.store("items").put({ id: "rollback", value: 1 });
                throw new Error("boom");
            }),
        ).rejects.toThrow("boom");
        expect(await db.run(["items"], "readonly", async (tx) => tx.store("items").get("rollback"))).toBeUndefined();
    });

    it("clears every store and rejects after close", async () => {
        const db = await openTestDatabase();
        await db.run(["items"], "readwrite", async (tx) => {
            await tx.store("items").put({ id: "a", value: 1 });
        });
        await db.clearAll();
        expect(await db.run(["items"], "readonly", async (tx) => tx.store("items").count())).toBe(0);
        db.close();
        expect(db.closed).toBe(true);
        await expect(db.run(["items"], "readonly", () => Promise.resolve(1))).rejects.toMatchObject({
            name: "InvalidStateError",
        });
    });

    it("reports unsupported storage when the factory is absent", async () => {
        const result = await openIndexedDb(SCHEMA, { indexedDB: undefined, keyRange: undefined });
        expect(result).toEqual({ kind: "unavailable", reason: "unsupported" });
    });

    it("classifies quota and closed-connection errors", () => {
        expect(isQuotaExceededError(new DOMException("full", "QuotaExceededError"))).toBe(true);
        expect(isInvalidStateError(new DOMException("closed", "InvalidStateError"))).toBe(true);
        expect(isQuotaExceededError(new Error("other"))).toBe(false);
        expect(isInvalidStateError(new Error("other"))).toBe(false);
    });
});
