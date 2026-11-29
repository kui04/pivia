import { forceCloseDatabase } from "fake-indexeddb";
import { type DBSchema, unwrap } from "idb";
import { describe, expect, it, vi } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import type { DatabaseDefinition } from "./types";

import { closeDatabase, isDatabaseClosed, openIndexedDb, runTransaction } from "./database";
import { createLazyDatabase } from "./lazy";

type Item = { readonly id: string; readonly value: number };

interface TestStores extends DBSchema {
    readonly items: {
        readonly key: string;
        readonly value: Item;
    };
}

const SCHEMA: DatabaseDefinition<TestStores> = {
    name: "pivia.lazy.test",
    upgrade(database) {
        if (!database.objectStoreNames.contains("items")) {
            database.createObjectStore("items", { keyPath: "id" });
        }
    },
    version: 1,
};

installFakeIndexedDb();

// fake-indexeddb declares the parameter as the constructor type, but the implementation takes an
// open database instance (build/esm/forceCloseDatabase.js).
const forceClose = forceCloseDatabase as unknown as (database: IDBDatabase) => void;

async function countItems(): Promise<number> {
    const opened = await openIndexedDb(SCHEMA);
    if (opened.kind !== "open") {
        throw new Error("Expected an open database.");
    }
    const count = await runTransaction(opened.database, ["items"], "readonly", (tx) => tx.objectStore("items").count());
    opened.database.close();
    return count;
}

async function seed(): Promise<void> {
    const opened = await openIndexedDb(SCHEMA);
    if (opened.kind !== "open") {
        throw new Error("Expected an open database.");
    }
    await runTransaction(opened.database, ["items"], "readwrite", async (tx) => {
        await tx.objectStore("items").put({ id: "a", value: 1 });
    });
    opened.database.close();
}

describe("createLazyDatabase", () => {
    it("opens lazily and reports the backend", async () => {
        const lazy = createLazyDatabase(SCHEMA);
        expect(await lazy.status()).toEqual({ kind: "indexeddb" });
        const handle = await lazy.open();
        expect(handle).not.toBeNull();
        if (handle === null) {
            throw new Error("Expected an open database.");
        }
        expect(isDatabaseClosed(handle)).toBe(false);
    });

    it("reopens after closeDatabase", async () => {
        const lazy = createLazyDatabase(SCHEMA);
        const first = await lazy.open();
        if (first === null) {
            throw new Error("Expected an open database.");
        }
        closeDatabase(first);
        expect(isDatabaseClosed(first)).toBe(true);

        const second = await lazy.open();
        expect(second).not.toBeNull();
        expect(second).not.toBe(first);
        if (second !== null) {
            closeDatabase(second);
        }
    });

    it("reopens after the browser terminates the connection", async () => {
        const lazy = createLazyDatabase(SCHEMA);
        const first = await lazy.open();
        if (first === null) {
            throw new Error("Expected an open database.");
        }
        forceClose(unwrap(first));
        await vi.waitFor(() => {
            expect(isDatabaseClosed(first)).toBe(true);
        });

        const second = await lazy.open();
        expect(second).not.toBeNull();
        expect(second).not.toBe(first);
        if (second !== null) {
            closeDatabase(second);
        }
    });

    it("stays in memory after degrade", async () => {
        const lazy = createLazyDatabase(SCHEMA);
        lazy.degrade("quota_exceeded");
        expect(await lazy.status()).toEqual({ kind: "memory", reason: "quota_exceeded" });
        expect(await lazy.open()).toBeNull();
    });

    it("clears a database that the lazy handle never opened", async () => {
        await seed();
        const lazy = createLazyDatabase(SCHEMA);
        await lazy.clearAll();
        expect(await countItems()).toBe(0);
    });

    it("clears a database after the handle degraded to memory", async () => {
        await seed();
        const lazy = createLazyDatabase(SCHEMA);
        lazy.degrade("quota_exceeded");
        await lazy.clearAll();
        expect(await countItems()).toBe(0);
    });

    it("reports unsupported storage as memory", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const lazy = createLazyDatabase(SCHEMA);
        expect(await lazy.status()).toEqual({ kind: "memory", reason: "unsupported" });
    });

    it("rejects clearAll when the cleanup connection fails", async () => {
        const failing = {
            open: () => {
                throw new Error("denied");
            },
        } as unknown as IDBFactory;
        vi.stubGlobal("indexedDB", failing);
        const lazy = createLazyDatabase(SCHEMA);
        await expect(lazy.clearAll()).rejects.toThrow("IndexedDB cleanup is unavailable");
    });
});
