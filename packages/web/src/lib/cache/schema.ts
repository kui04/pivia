import type { DatabaseSchema } from "@/lib/indexeddb";

import { CATALOG_STORE_DEFINITIONS, type CatalogStores } from "./catalog/schema";
import { SESSION_STORE_DEFINITIONS, type SessionStores } from "./session/schema";

/** Object stores owned by the app cache. */
export type CacheStores = CatalogStores & SessionStores;

/** Database name and store layout shared by the cache slices. */
export const CACHE_SCHEMA: DatabaseSchema<CacheStores> = {
    name: "pivia.cache.v1",
    stores: {
        ...CATALOG_STORE_DEFINITIONS,
        ...SESSION_STORE_DEFINITIONS,
    },
    version: 1,
};
