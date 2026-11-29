import { describe, expect, it } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import { closeDatabase, openIndexedDb } from "../indexeddb/database";
import { CACHE_SCHEMA } from "./schema";

installFakeIndexedDb();

describe("CACHE_SCHEMA", () => {
    it("declares the composite session entry key in the right order", async () => {
        const opened = await openIndexedDb(CACHE_SCHEMA);
        if (opened.kind !== "open") {
            throw new Error("Expected an open database.");
        }
        closeDatabase(opened.database);

        const factory = globalThis.indexedDB;
        const raw = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = factory.open(CACHE_SCHEMA.name, CACHE_SCHEMA.version);
            request.onsuccess = () => {
                resolve(request.result);
            };
            request.onerror = () => {
                reject(request.error ?? new Error("Failed to open the database."));
            };
        });

        expect(raw.transaction("session_entries", "readonly").objectStore("session_entries").keyPath).toEqual([
            "sessionId",
            "index",
        ]);
        expect(raw.transaction("session_meta", "readonly").objectStore("session_meta").keyPath).toBe("sessionId");
        expect(raw.transaction("workspace_catalog", "readonly").objectStore("workspace_catalog").keyPath).toBe("key");
        raw.close();
    });
});
