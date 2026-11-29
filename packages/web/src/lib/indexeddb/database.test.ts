import type { DBSchema } from "idb";

import { describe, expect, it, vi } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import type { DatabaseDefinition } from "./types";

import { clearDatabase, closeDatabase, isDatabaseClosed, openIndexedDb, runTransaction } from "./database";
import { isInvalidStateError, isQuotaExceededError } from "./errors";

type Item = { readonly id: string; readonly value: number };

interface TestStores extends DBSchema {
    readonly items: {
        readonly key: string;
        readonly value: Item;
    };
}

const SCHEMA: DatabaseDefinition<TestStores> = {
    name: "pivia.indexeddb.test",
    upgrade(database) {
        if (!database.objectStoreNames.contains("items")) {
            database.createObjectStore("items", { keyPath: "id" });
        }
    },
    version: 1,
};

installFakeIndexedDb();

async function openTestDatabase() {
    const result = await openIndexedDb(SCHEMA);
    if (result.kind !== "open") {
        throw new Error(`Expected an open database, got ${result.reason}`);
    }
    return result.database;
}

describe("openIndexedDb", () => {
    it("creates the schema and reads and writes typed rows", async () => {
        const db = await openTestDatabase();
        await runTransaction(db, ["items"], "readwrite", async (tx) => {
            await tx.objectStore("items").put({ id: "a", value: 1 });
        });
        expect(await runTransaction(db, ["items"], "readonly", (tx) => tx.objectStore("items").get("a"))).toEqual({
            id: "a",
            value: 1,
        });
        expect(await runTransaction(db, ["items"], "readonly", (tx) => tx.objectStore("items").count())).toBe(1);
        await runTransaction(db, ["items"], "readwrite", async (tx) => {
            await tx.objectStore("items").delete("a");
        });
        expect(await runTransaction(db, ["items"], "readonly", (tx) => tx.objectStore("items").count())).toBe(0);
    });

    it("aborts a transaction when the callback throws", async () => {
        const db = await openTestDatabase();
        await expect(
            runTransaction(db, ["items"], "readwrite", async (tx) => {
                await tx.objectStore("items").put({ id: "rollback", value: 1 });
                throw new Error("boom");
            }),
        ).rejects.toThrow("boom");
        expect(
            await runTransaction(db, ["items"], "readonly", (tx) => tx.objectStore("items").get("rollback")),
        ).toBeUndefined();
    });

    it("clears every store and rejects after close", async () => {
        const db = await openTestDatabase();
        await runTransaction(db, ["items"], "readwrite", async (tx) => {
            await tx.objectStore("items").put({ id: "a", value: 1 });
        });
        await clearDatabase(db);
        expect(await runTransaction(db, ["items"], "readonly", (tx) => tx.objectStore("items").count())).toBe(0);
        closeDatabase(db);
        expect(isDatabaseClosed(db)).toBe(true);
        await expect(runTransaction(db, ["items"], "readonly", () => Promise.resolve(1))).rejects.toMatchObject({
            name: "InvalidStateError",
        });
    });

    it("reports unsupported storage when the factory is absent", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const result = await openIndexedDb(SCHEMA);
        expect(result).toEqual({ kind: "unavailable", reason: "unsupported" });
    });

    it("classifies quota and closed-connection errors", () => {
        expect(isQuotaExceededError(new DOMException("full", "QuotaExceededError"))).toBe(true);
        expect(isInvalidStateError(new DOMException("closed", "InvalidStateError"))).toBe(true);
        expect(isQuotaExceededError(new Error("other"))).toBe(false);
        expect(isInvalidStateError(new Error("other"))).toBe(false);
    });
});
