import type { DatabaseDefinition } from "@/lib/indexeddb";

import { CATALOG_STORE, type CatalogStores } from "./catalog/schema";
import { SESSION_STORE, type SessionStores } from "./session/schema";

/** Object stores owned by the app cache. */
export interface CacheStores extends CatalogStores, SessionStores {}

/** Database name, version, and store layout shared by the cache slices. */
export const CACHE_SCHEMA: DatabaseDefinition<CacheStores> = {
    name: "pivia.cache.v1",
    upgrade(database) {
        // Key paths must stay in sync with CatalogRecord.key, SessionEntryRow.sessionId and SessionEntryRow.index.
        if (!database.objectStoreNames.contains(CATALOG_STORE)) {
            database.createObjectStore(CATALOG_STORE, { keyPath: "key" });
        }
        if (!database.objectStoreNames.contains(SESSION_STORE.sessionMeta)) {
            database.createObjectStore(SESSION_STORE.sessionMeta, { keyPath: "sessionId" });
        }
        if (!database.objectStoreNames.contains(SESSION_STORE.sessionEntries)) {
            database.createObjectStore(SESSION_STORE.sessionEntries, { keyPath: ["sessionId", "index"] });
        }
    },
    version: 1,
};
