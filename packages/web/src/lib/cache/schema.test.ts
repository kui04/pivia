import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { openIndexedDb } from "../indexeddb/database";
import { CACHE_SCHEMA } from "./schema";

describe("CACHE_SCHEMA", () => {
    it("declares the composite session entry key in the right order", async () => {
        const factory = new IDBFactory();
        const opened = await openIndexedDb(CACHE_SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
        if (opened.kind !== "open") {
            throw new Error("Expected an open database.");
        }
        opened.database.close();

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
