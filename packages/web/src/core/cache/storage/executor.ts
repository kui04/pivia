import type { HostId } from "@pivia/protocol";
import type { IDBPDatabase, IDBPTransaction, StoreNames } from "idb";

import { openDB } from "idb";
import { Type } from "typebox";
import { Value } from "typebox/value";

import { Logger } from "@/core/logger";

import { parseSessionMetaRecord } from "../core/codec";
import { planSessionEviction } from "../core/eviction";
import {
    type CacheBudget,
    type CacheDisableReason,
    type CacheStatus,
    type PinnedSessionKey,
    sessionCompositeKey,
    type SessionEvictionCandidate,
} from "../types";
import { APP_CACHE_DB_VERSION, type AppCacheDbSchema, sessionEntriesKeyRange, upgradeAppCacheDb } from "./schema";

/** Outcome of executing a cache read or write through {@link CacheExecutor}. */
export type CacheExecOutcome<Result> =
    { readonly kind: "completed"; readonly value: Result } | { readonly kind: "disabled" };

/** Configuration for {@link CacheExecutor}. */
export interface CacheExecutorOptions {
    readonly budget: CacheBudget;
    readonly dbName: string;
    readonly getPinnedSessions?: (() => readonly PinnedSessionKey[]) | undefined;
}

const closedDatabases = new WeakSet<object>();

class OpenDbError extends Error {
    readonly reason: CacheDisableReason;

    constructor(reason: CacheDisableReason, options?: ErrorOptions) {
        super(`IndexedDB is unavailable (${reason}).`, options);
        this.name = "OpenDbError";
        this.reason = reason;
    }
}

/**
 * Storage execution boundary coordinating IndexedDB connection reuse, quota eviction retries,
 * and disabling caching cleanly when IndexedDB throws or becomes unavailable.
 */
export class CacheExecutor {
    readonly #budget: CacheBudget;
    readonly #dbName: string;
    #dbPromise: null | Promise<IDBPDatabase<AppCacheDbSchema>> = null;
    readonly #getPinnedSessions: () => readonly PinnedSessionKey[];
    #status: CacheStatus = { kind: "active" };

    constructor(options: CacheExecutorOptions) {
        this.#budget = options.budget;
        this.#dbName = options.dbName;
        this.#getPinnedSessions = options.getPinnedSessions ?? (() => []);
    }

    /** Clears every store in the cache database, even if caching was disabled earlier. */
    async clearAll(): Promise<void> {
        await this.#runCleanup(async (database) => {
            await runTransaction(database, ["catalogs", "sessionMeta", "sessionEntries"], "readwrite", async (tx) => {
                await Promise.all([
                    tx.objectStore("catalogs").clear(),
                    tx.objectStore("sessionMeta").clear(),
                    tx.objectStore("sessionEntries").clear(),
                ]);
            });
        });
    }

    /** Clears every cached record belonging to `hostId`, leaving other hosts untouched. */
    async clearHost(hostId: HostId): Promise<void> {
        await this.#runCleanup(async (database) => {
            await runTransaction(database, ["catalogs", "sessionMeta", "sessionEntries"], "readwrite", async (tx) => {
                await Promise.all([
                    tx.objectStore("catalogs").delete(hostId),
                    deleteHostIndexKeys(tx, "sessionMeta", hostId),
                    deleteHostIndexKeys(tx, "sessionEntries", hostId),
                ]);
            });
        });
    }

    /** Closes any active IndexedDB handle; the next operation reopens if still active. */
    close(): void {
        const pending = this.#dbPromise;
        this.#dbPromise = null;
        if (pending !== null) {
            void pending
                .then((handle) => {
                    closeDatabase(handle);
                })
                .catch(() => undefined);
        }
    }

    /** Evicts oldest unpinned sessions until both count and byte budgets are satisfied. */
    async evictToBudget(): Promise<void> {
        const database = await this.#open();
        if (database === null) {
            return;
        }
        try {
            const candidates = await this.#loadCandidates(database);
            const toEvict = planSessionEviction(candidates, this.#budget, this.#getPinnedSessions());
            if (toEvict.length === 0) {
                return;
            }
            await deleteSessions(database, toEvict);
        } catch (error) {
            Logger.warn("Cache eviction failed; disabling cache", error);
            this.#disable(classifyError(error));
        }
    }

    /** Runs a readonly transaction, or returns `{ kind: "disabled" }` if caching is unavailable. */
    async read<Names extends readonly StoreNames<AppCacheDbSchema>[], Result>(
        storeNames: Names,
        callback: (transaction: IDBPTransaction<AppCacheDbSchema, Names, "readonly">) => Promise<Result>,
    ): Promise<CacheExecOutcome<Result>> {
        const database = await this.#open();
        if (database === null) {
            return { kind: "disabled" };
        }
        try {
            const value = await runTransaction(database, storeNames, "readonly", callback);
            return { kind: "completed", value };
        } catch (error) {
            Logger.warn("Cache read failed; disabling cache", error);
            this.#disable(classifyError(error));
            return { kind: "disabled" };
        }
    }

    /** Returns whether caching is currently active or disabled (with reason). */
    status(): CacheStatus {
        return this.#status;
    }

    /**
     * Runs a readwrite transaction, retrying once after emergency eviction on `QuotaExceededError`.
     *
     * Any unrecoverable failure disables caching for the rest of the page session.
     */
    async write<Names extends readonly StoreNames<AppCacheDbSchema>[], Result>(
        storeNames: Names,
        callback: (transaction: IDBPTransaction<AppCacheDbSchema, Names, "readwrite">) => Promise<Result>,
    ): Promise<CacheExecOutcome<Result>> {
        const database = await this.#open();
        if (database === null) {
            return { kind: "disabled" };
        }
        try {
            const value = await runTransaction(database, storeNames, "readwrite", callback);
            return { kind: "completed", value };
        } catch (error) {
            if (!isQuotaExceededError(error)) {
                Logger.warn("Cache write failed; disabling cache", error);
                this.#disable(classifyError(error));
                return { kind: "disabled" };
            }

            try {
                const evictedCount = await this.#evictOldestUnpinned(database);
                if (evictedCount === 0) {
                    Logger.warn("Cache quota exceeded with no evictable sessions; disabling cache");
                    this.#disable("quota_exceeded");
                    return { kind: "disabled" };
                }
                const value = await runTransaction(database, storeNames, "readwrite", callback);
                return { kind: "completed", value };
            } catch (retryError) {
                Logger.warn("Cache write failed after quota eviction; disabling cache", retryError);
                this.#disable(isQuotaExceededError(retryError) ? "quota_exceeded" : classifyError(retryError));
                return { kind: "disabled" };
            }
        }
    }

    #disable(reason: CacheDisableReason): void {
        if (this.#status.kind === "disabled") {
            return;
        }
        this.#status = { kind: "disabled", reason };
        this.close();
    }

    async #evictOldestUnpinned(database: IDBPDatabase<AppCacheDbSchema>): Promise<number> {
        const candidates = await this.#loadCandidates(database);
        const pinnedKeys = new Set(
            this.#getPinnedSessions().map((key) => sessionCompositeKey(key.hostId, key.sessionId)),
        );
        const unpinned = candidates
            .filter((candidate) => !pinnedKeys.has(sessionCompositeKey(candidate.hostId, candidate.sessionId)))
            .sort((a, b) => a.lastAccessedAtMs - b.lastAccessedAtMs);
        if (unpinned.length === 0) {
            return 0;
        }
        const evictCount = Math.max(1, Math.ceil(unpinned.length / 2));
        const targets = unpinned.slice(0, evictCount).map(({ hostId, sessionId }) => ({ hostId, sessionId }));
        await deleteSessions(database, targets);
        return targets.length;
    }

    async #loadCandidates(database: IDBPDatabase<AppCacheDbSchema>): Promise<SessionEvictionCandidate[]> {
        return runTransaction(database, ["sessionMeta"], "readonly", async (tx) => {
            const rows = await tx.objectStore("sessionMeta").getAll();
            const candidates: SessionEvictionCandidate[] = [];
            for (const row of rows) {
                const parsed = parseSessionMetaRecord(row);
                if (parsed !== null) {
                    candidates.push({
                        approxBytes: parsed.approxBytes,
                        hostId: parsed.hostId,
                        lastAccessedAtMs: parsed.lastAccessedAtMs,
                        sessionId: parsed.sessionId,
                    });
                }
            }
            return candidates;
        });
    }

    async #open(): Promise<IDBPDatabase<AppCacheDbSchema> | null> {
        if (this.#status.kind === "disabled") {
            return null;
        }
        if (this.#dbPromise !== null) {
            const pending = this.#dbPromise;
            const existing = await pending;
            if (!isDatabaseClosed(existing)) {
                return existing;
            }
            if (this.#dbPromise !== pending) {
                return this.#open();
            }
            this.#dbPromise = null;
        }

        const opening = openAppCacheDb(this.#dbName, {
            onBlocked: () => this.#disable("blocked"),
        }).catch((error: unknown) => {
            if (this.#dbPromise === opening) {
                this.#dbPromise = null;
            }
            throw error;
        });
        this.#dbPromise = opening;

        try {
            const opened = await opening;
            if (this.status().kind !== "active") {
                closeDatabase(opened);
                return null;
            }
            return opened;
        } catch (error) {
            Logger.warn("IndexedDB open failed; disabling cache", error);
            this.#disable(classifyError(error));
            return null;
        }
    }

    async #runCleanup(operation: (database: IDBPDatabase<AppCacheDbSchema>) => Promise<void>): Promise<void> {
        const active = await this.#open();
        if (active !== null) {
            await operation(active);
            return;
        }

        // Even after disabling, try a temporary connection so sign-out clears earlier-session data.
        let temporary: IDBPDatabase<AppCacheDbSchema>;
        try {
            temporary = await openAppCacheDb(this.#dbName, {});
        } catch (error) {
            const reason = classifyError(error);
            if (reason === "unsupported" || reason === "denied") {
                return;
            }
            throw error;
        }
        try {
            await operation(temporary);
        } finally {
            closeDatabase(temporary);
        }
    }
}

/** Errors a refused storage access raises; the two browsers report it under different names. */
const DeniedAccessErrorSchema = Type.Object({
    name: Type.Union([Type.Literal("NotAllowedError"), Type.Literal("SecurityError")]),
});

function classifyError(error: unknown): CacheDisableReason {
    if (error instanceof OpenDbError) {
        return error.reason;
    }
    if (isQuotaExceededError(error)) {
        return "quota_exceeded";
    }
    return Value.Check(DeniedAccessErrorSchema, error) ? "denied" : "error";
}

function closeDatabase(database: IDBPDatabase<AppCacheDbSchema>): void {
    closedDatabases.add(database);
    database.close();
}

async function deleteHostIndexKeys(
    tx: IDBPTransaction<AppCacheDbSchema, readonly ["catalogs", "sessionMeta", "sessionEntries"], "readwrite">,
    storeName: "sessionEntries" | "sessionMeta",
    hostId: HostId,
): Promise<void> {
    if (storeName === "sessionMeta") {
        const store = tx.objectStore("sessionMeta");
        const keys = await store.index("byHost").getAllKeys(hostId);
        await Promise.all(keys.map((key) => store.delete(key)));
        return;
    }
    const store = tx.objectStore("sessionEntries");
    const keys = await store.index("byHost").getAllKeys(hostId);
    await Promise.all(keys.map((key) => store.delete(key)));
}

async function deleteSessions(
    database: IDBPDatabase<AppCacheDbSchema>,
    sessions: readonly PinnedSessionKey[],
): Promise<void> {
    await runTransaction(database, ["sessionMeta", "sessionEntries"], "readwrite", async (tx) => {
        const metaStore = tx.objectStore("sessionMeta");
        const entryStore = tx.objectStore("sessionEntries");
        await Promise.all(
            sessions.flatMap(({ hostId, sessionId }) => [
                metaStore.delete([hostId, sessionId]),
                entryStore.delete(sessionEntriesKeyRange(hostId, sessionId)),
            ]),
        );
    });
}

function isDatabaseClosed(database: IDBPDatabase<AppCacheDbSchema>): boolean {
    return closedDatabases.has(database);
}

function isQuotaExceededError(error: unknown): boolean {
    if (typeof DOMException !== "undefined" && error instanceof DOMException) {
        return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED";
    }
    return (
        error instanceof Error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")
    );
}

function openAppCacheDb(
    dbName: string,
    hooks: { readonly onBlocked?: (() => void) | undefined },
): Promise<IDBPDatabase<AppCacheDbSchema>> {
    const globals = globalThis as {
        readonly IDBKeyRange?: typeof IDBKeyRange;
        readonly indexedDB?: IDBFactory;
    };
    if (globals.indexedDB === undefined || globals.IDBKeyRange === undefined) {
        return Promise.reject(new OpenDbError("unsupported"));
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        let database: IDBPDatabase<AppCacheDbSchema> | null = null;
        const fail = (error: OpenDbError): void => {
            if (settled) {
                return;
            }
            settled = true;
            reject(error);
        };

        try {
            void openDB<AppCacheDbSchema>(dbName, APP_CACHE_DB_VERSION, {
                blocked: () => {
                    hooks.onBlocked?.();
                    fail(new OpenDbError("blocked"));
                },
                blocking: () => {
                    if (database !== null) {
                        closeDatabase(database);
                    }
                },
                terminated: () => {
                    if (database !== null) {
                        closedDatabases.add(database);
                    }
                },
                upgrade: upgradeAppCacheDb,
            }).then(
                (opened) => {
                    if (settled) {
                        opened.close();
                        return;
                    }
                    database = opened;
                    settled = true;
                    resolve(opened);
                },
                (error: unknown) => {
                    fail(new OpenDbError(classifyError(error), { cause: error }));
                },
            );
        } catch (error) {
            fail(new OpenDbError(classifyError(error), { cause: error }));
        }
    });
}

/**
 * Runs one transaction over `storeNames` and resolves after it commits.
 *
 * Do not await non-IndexedDB work inside `callback`: the browser commits the transaction as soon
 * as its request queue empties. A callback error aborts the transaction, so no partial write
 * survives.
 */
async function runTransaction<
    Names extends readonly StoreNames<AppCacheDbSchema>[],
    Mode extends "readonly" | "readwrite",
    Result,
>(
    database: IDBPDatabase<AppCacheDbSchema>,
    storeNames: Names,
    mode: Mode,
    callback: (transaction: IDBPTransaction<AppCacheDbSchema, Names, Mode>) => Promise<Result>,
): Promise<Result> {
    const transaction = database.transaction(storeNames, mode);
    try {
        const result = await callback(transaction);
        await transaction.done;
        return result;
    } catch (error) {
        try {
            transaction.abort();
        } catch {
            // The transaction can already be inactive after its own error.
        }
        // Keep the abort rejection from masking the callback error.
        void transaction.done.catch(() => undefined);
        throw error;
    }
}
