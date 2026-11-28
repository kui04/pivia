import type { CacheDatabaseOptions, CacheLifecycle, CacheStatus, ClearableCache, ClockOptions } from "./shared";

import { createCatalogCache, type WorkspaceCatalogCache } from "./catalog";
import { createCacheDatabase } from "./database";
import { createSessionCache, type SessionCache, type SessionCacheBudgetOptions } from "./session";

/** The client cache composed from one database and its domain slices. */
export interface AppCache extends ClearableCache {
    readonly catalog: WorkspaceCatalogCache;
    getStatus(): Promise<CacheStatus>;
    readonly sessions: SessionCache;
}

/** Construction options for the app cache. */
export interface AppCacheOptions extends CacheDatabaseOptions, ClockOptions, SessionCacheBudgetOptions {}

/**
 * Creates one IndexedDB database and wires the domain cache slices over it.
 *
 * The database opens lazily on the first read or write, so constructing the cache has no
 * browser side effect in Node unit tests. `clearAll` closes the cache before it touches disk:
 * later reads return the empty memory mirror and later writes are ignored, so an in-flight
 * sign-out cannot be overwritten by a pending prompt or token append.
 */
export function createAppCache(options: AppCacheOptions = {}): AppCache {
    const database = createCacheDatabase(options);
    let closed = false;
    let generation = 0;
    const lifecycle: CacheLifecycle = {
        generation: () => generation,
        isOpen: () => !closed,
    };
    const sessions = createSessionCache(database, { ...options, lifecycle });
    const catalog = createCatalogCache(database, {
        lifecycle,
        logger: options.logger,
        onQuotaPressure: async () => (await sessions.evictOldest(1)) > 0,
    });

    return {
        catalog,
        clearAll: async () => {
            closed = true;
            generation += 1;
            sessions.clearMemory();
            catalog.clearMemory();
            await database.clearAll();
        },
        getStatus: () => database.status(),
        sessions,
    };
}
