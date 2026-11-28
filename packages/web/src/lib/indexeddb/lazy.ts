import type { IndexedDb } from "./database";
import type { DatabaseSchema, DatabaseUnavailableReason, IndexedDbOptions, StoreMap } from "./types";

import { Log } from "../log";
import { openIndexedDb } from "./database";

/** How a lazy database is backed after the first open attempt. */
export type DatabaseBackend = "indexeddb" | "memory";

/** Why a lazy database stays in memory. */
export type DatabaseFallbackReason = "quota_exceeded" | DatabaseUnavailableReason;

/** Current backend and, in memory mode, the reason the database was abandoned. */
export type DatabaseStatus =
    { readonly kind: "indexeddb" } | { readonly kind: "memory"; readonly reason: DatabaseFallbackReason };

/** Lazily opened database with a memory fallback shared by every domain slice. */
export interface LazyDatabase<Stores extends StoreMap> {
    /**
     * Clears every store.
     *
     * Attempts a temporary connection even when the lazy handle was never opened or already fell
     * back to memory, so sign-out also clears data written by an earlier page load. Rejects when
     * the cleanup connection cannot be opened or the clear fails. Unsupported or denied storage
     * has nothing on disk to clear.
     */
    clearAll(): Promise<void>;
    /** Marks the database unusable; later operations stay in memory until reload. */
    degrade(reason: DatabaseFallbackReason): void;
    /** Returns the open handle, or null after the database fell back to memory. */
    open(): Promise<IndexedDb<Stores> | null>;
    /** Opens the database if needed and reports the active backend and fallback reason. */
    status(): Promise<DatabaseStatus>;
}

/** Options for {@link createLazyDatabase}. */
export interface LazyDatabaseOptions extends IndexedDbOptions {
    readonly logger?: Log | undefined;
}

/**
 * Wraps `openIndexedDb` with lazy opening and a permanent memory fallback.
 *
 * The first `open()` decides the backend. A failed open or a `degrade()` call keeps every later
 * call in memory until the page reloads, so one storage failure never turns into a retry storm.
 */
export function createLazyDatabase<Stores extends StoreMap>(
    schema: DatabaseSchema<Stores>,
    options: LazyDatabaseOptions = {},
): LazyDatabase<Stores> {
    const logger = options.logger ?? Log;
    let handlePromise: null | Promise<IndexedDb<Stores> | null> = null;
    let fallbackReason: DatabaseFallbackReason | null = null;

    const open = async (): Promise<IndexedDb<Stores> | null> => {
        if (fallbackReason !== null) {
            return null;
        }
        if (handlePromise !== null) {
            const pending = handlePromise;
            const existing = await pending;
            if (existing !== null && !existing.closed) {
                return existing;
            }
            // Another caller may already have replaced the closed handle while this one awaited.
            if (handlePromise !== pending) {
                return handlePromise;
            }
            handlePromise = null;
        }

        const opening = openIndexedDb(schema, options)
            .then((result) => {
                if (result.kind === "unavailable") {
                    fallbackReason = result.reason;
                    return null;
                }
                return result.database;
            })
            .catch((error: unknown) => {
                logger.warn("IndexedDB open failed; using memory", error);
                fallbackReason = "error";
                return null;
            });
        handlePromise = opening;
        return opening;
    };

    return {
        async clearAll() {
            const result = await openIndexedDb(schema, options).catch((error: unknown) => {
                logger.warn("IndexedDB cleanup open failed", error);
                throw error;
            });
            if (result.kind === "unavailable") {
                if (result.reason === "unsupported" || result.reason === "denied") {
                    return;
                }
                logger.warn("IndexedDB cleanup is unavailable", { reason: result.reason });
                throw new Error(`IndexedDB cleanup is unavailable (${result.reason}).`);
            }
            try {
                await result.database.clearAll();
            } finally {
                result.database.close();
            }
        },
        degrade(reason) {
            fallbackReason = reason;
            const pending = handlePromise;
            handlePromise = null;
            if (pending !== null) {
                void pending
                    .then((handle) => {
                        handle?.close();
                    })
                    .catch(() => undefined);
            }
        },
        open,
        async status() {
            const handle = await open();
            if (handle === null) {
                return { kind: "memory", reason: fallbackReason ?? "error" };
            }
            return { kind: "indexeddb" };
        },
    };
}
