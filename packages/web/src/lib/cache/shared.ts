import type { DatabaseBackend, DatabaseFallbackReason, DatabaseStatus, LazyDatabaseOptions } from "@/lib/indexeddb";

/** How the cache persists records right now. */
export type CacheBackend = DatabaseBackend;

/** Options for the lazy cache database. */
export type CacheDatabaseOptions = LazyDatabaseOptions;

/** Why the cache writes to memory instead of IndexedDB. */
export type CacheFallbackReason = DatabaseFallbackReason;

/** Lets the composition root stop reads and writes after `clearAll`. */
export interface CacheLifecycle {
    /** Increments when `clearAll` starts, so an in-flight write can abort. */
    readonly generation: () => number;
    /** False after `clearAll`; the slices must not read or write persisted data. */
    readonly isOpen: () => boolean;
}

/** Current backend and fallback reason for the auth-scoped cache. */
export type CacheStatus = DatabaseStatus;

/** Auth-scoped cache lifecycle required on sign-out or `401`. Public asset caches are separate. */
export interface ClearableCache {
    clearAll(): Promise<void>;
}

/** Injected clock for time-dependent cache behavior. */
export interface ClockOptions {
    /** Defaults to `Date.now`. */
    readonly nowMs?: (() => number) | undefined;
}
