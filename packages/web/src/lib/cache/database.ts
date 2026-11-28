import { createLazyDatabase, type LazyDatabase } from "@/lib/indexeddb";

import type { CacheDatabaseOptions } from "./shared";

import { CACHE_SCHEMA, type CacheStores } from "./schema";

/** Lazy database handle shared by the domain cache slices. */
export type CacheDatabase = LazyDatabase<CacheStores>;

/** Creates the lazy connection and memory-fallback policy used by the cache slices. */
export function createCacheDatabase(options: CacheDatabaseOptions = {}): CacheDatabase {
    return createLazyDatabase(CACHE_SCHEMA, options);
}
