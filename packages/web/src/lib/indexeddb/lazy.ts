import type { DBSchema, IDBPDatabase, IDBPTransaction, StoreNames } from "idb";

import type { DatabaseDefinition, DatabaseUnavailableReason } from "./types";

import { Logger } from "../logger";
import { clearDatabase, closeDatabase, isDatabaseClosed, openIndexedDb, runTransaction } from "./database";

/** Why a lazy database stays in memory. */
export type DatabaseFallbackReason = "quota_exceeded" | DatabaseUnavailableReason;

/** Current backend and, in memory mode, the reason the database was abandoned. */
export type DatabaseStatus =
    { readonly kind: "indexeddb" } | { readonly kind: "memory"; readonly reason: DatabaseFallbackReason };

/** Result of one transaction on a lazy database. */
export type DatabaseTransactionOutcome<Result> =
    { readonly kind: "completed"; readonly result: Result } | { readonly kind: "memory" };

/** Lazily opened database with a memory fallback shared by every domain slice. */
export interface LazyDatabase<DBTypes extends DBSchema> {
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
    open(): Promise<IDBPDatabase<DBTypes> | null>;
    /**
     * Opens the database if needed and runs one transaction over `storeNames`.
     *
     * Resolves `memory` when the database already fell back to memory. A callback error aborts the
     * transaction, so no partial write survives. Retry policy stays with the caller, because a
     * callback can have external effects that a second run would repeat.
     */
    run<Names extends readonly StoreNames<DBTypes>[], Mode extends "readonly" | "readwrite", Result>(
        storeNames: Names,
        mode: Mode,
        callback: (transaction: IDBPTransaction<DBTypes, Names, Mode>) => Promise<Result>,
    ): Promise<DatabaseTransactionOutcome<Result>>;
    /** Opens the database if needed and reports the active backend and fallback reason. */
    status(): Promise<DatabaseStatus>;
}

/** Options for {@link createLazyDatabase}. */
export interface LazyDatabaseOptions {
    readonly logger?: Logger | undefined;
}

/**
 * Wraps `openIndexedDb` with lazy opening and a permanent memory fallback.
 *
 * The first `open()` decides the backend. A failed open or a `degrade()` call keeps every later
 * call in memory until the page reloads, so one storage failure never turns into a retry storm.
 */
export function createLazyDatabase<DBTypes extends DBSchema>(
    definition: DatabaseDefinition<DBTypes>,
    options: LazyDatabaseOptions = {},
): LazyDatabase<DBTypes> {
    const logger = options.logger ?? Logger;
    let handlePromise: null | Promise<IDBPDatabase<DBTypes> | null> = null;
    let fallbackReason: DatabaseFallbackReason | null = null;

    const open = async (): Promise<IDBPDatabase<DBTypes> | null> => {
        if (fallbackReason !== null) {
            return null;
        }
        if (handlePromise !== null) {
            const pending = handlePromise;
            const existing = await pending;
            if (existing !== null && !isDatabaseClosed(existing)) {
                return existing;
            }
            // Another caller may already have replaced the closed handle while this one awaited.
            if (handlePromise !== pending) {
                return handlePromise;
            }
            handlePromise = null;
        }

        const opening = openIndexedDb(definition)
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

    const run = async <Names extends readonly StoreNames<DBTypes>[], Mode extends "readonly" | "readwrite", Result>(
        storeNames: Names,
        mode: Mode,
        callback: (transaction: IDBPTransaction<DBTypes, Names, Mode>) => Promise<Result>,
    ): Promise<DatabaseTransactionOutcome<Result>> => {
        const database = await open();
        if (database === null) {
            return { kind: "memory" };
        }
        return { kind: "completed", result: await runTransaction(database, storeNames, mode, callback) };
    };

    return {
        async clearAll() {
            const result = await openIndexedDb(definition);
            if (result.kind === "unavailable") {
                if (result.reason === "unsupported" || result.reason === "denied") {
                    return;
                }
                logger.warn("IndexedDB cleanup is unavailable", { reason: result.reason });
                throw new Error(`IndexedDB cleanup is unavailable (${result.reason}).`);
            }
            try {
                await clearDatabase(result.database);
            } finally {
                closeDatabase(result.database);
            }
        },
        degrade(reason) {
            fallbackReason = reason;
            const pending = handlePromise;
            handlePromise = null;
            if (pending !== null) {
                void pending
                    .then((handle) => {
                        if (handle !== null) {
                            closeDatabase(handle);
                        }
                    })
                    .catch(() => undefined);
            }
        },
        open,
        run,
        async status() {
            const handle = await open();
            if (handle === null) {
                return { kind: "memory", reason: fallbackReason ?? "error" };
            }
            return { kind: "indexeddb" };
        },
    };
}
