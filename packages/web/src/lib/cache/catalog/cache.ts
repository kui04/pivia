import type { CatalogSnapshot } from "@pivia/protocol";

import { type IndexedDb, isInvalidStateError, isQuotaExceededError } from "@/lib/indexeddb";

import type { CacheDatabase } from "../database";
import type { CacheStores } from "../schema";
import type { CacheLifecycle } from "../shared";
import type { WorkspaceCatalogCache } from "./types";

import { Log } from "../../log";
import { CATALOG_RECORD_KEY, CATALOG_STORE, parseCatalogRecord } from "./schema";

/** Options for {@link createCatalogCache}. */
export interface CatalogCacheOptions {
    readonly lifecycle?: CacheLifecycle | undefined;
    readonly logger?: Log | undefined;
    /**
     * Best-effort space reclamation when a write hits the quota.
     *
     * Resolves `true` when it freed space and the write should retry.
     */
    readonly onQuotaPressure?: (() => Promise<boolean>) | undefined;
}

/** Catalog cache with the in-memory mirror the app cache clears. */
export interface IndexedDbCatalogCache extends WorkspaceCatalogCache {
    /** Drops the in-memory mirror without touching IndexedDB. */
    clearMemory(): void;
}

interface CatalogReadResult {
    readonly kind: "corrupt" | "found" | "missing";
    readonly value?: CatalogSnapshot;
}

/** Creates the single-record workspace catalog cache over the shared lazy database. */
export function createCatalogCache(database: CacheDatabase, options: CatalogCacheOptions = {}): IndexedDbCatalogCache {
    const logger = options.logger ?? Log;
    const onQuotaPressure = options.onQuotaPressure;
    const lifecycle = options.lifecycle;

    const isOpen = (): boolean => lifecycle?.isOpen() ?? true;
    const currentGeneration = (): number => lifecycle?.generation() ?? 0;
    const writable = (epoch: number): boolean => isOpen() && currentGeneration() === epoch;

    let memory: CatalogSnapshot | null = null;

    const readFromDb = async (db: IndexedDb<CacheStores>): Promise<CatalogReadResult> => {
        return db.run([CATALOG_STORE], "readwrite", async (tx) => {
            const store = tx.store("workspace_catalog");
            const raw = await store.get(CATALOG_RECORD_KEY);
            if (raw === undefined) {
                return { kind: "missing" };
            }
            const record = parseCatalogRecord(raw, CATALOG_RECORD_KEY);
            if (record === null) {
                await store.delete(CATALOG_RECORD_KEY);
                return { kind: "corrupt" };
            }
            return { kind: "found", value: record.value };
        });
    };

    const get = async (): Promise<CatalogSnapshot | null> => {
        if (!isOpen()) {
            return memory;
        }
        const epoch = currentGeneration();
        const db = await database.open();
        if (db === null) {
            return memory;
        }

        const apply = (result: CatalogReadResult): CatalogSnapshot | null => {
            if (!writable(epoch)) {
                return memory;
            }
            if (result.kind === "found" && result.value !== undefined) {
                memory = result.value;
                return result.value;
            }
            memory = null;
            return null;
        };

        try {
            return apply(await readFromDb(db));
        } catch (error) {
            if (isInvalidStateError(error)) {
                const reopened = await database.open();
                if (reopened !== null) {
                    try {
                        return apply(await readFromDb(reopened));
                    } catch (retryError) {
                        logger.warn("IndexedDB catalog cache get retry failed", retryError);
                        return memory;
                    }
                }
                return memory;
            }
            logger.warn("IndexedDB catalog cache get failed; using memory", error);
            database.degrade(isQuotaExceededError(error) ? "quota_exceeded" : "error");
            return memory;
        }
    };

    const put = async (snapshot: CatalogSnapshot): Promise<void> => {
        if (!isOpen()) {
            return;
        }
        memory = snapshot;
        const epoch = currentGeneration();
        const db = await database.open();
        if (db === null) {
            return;
        }
        const write = async (target: IndexedDb<CacheStores>): Promise<void> => {
            await target.run([CATALOG_STORE], "readwrite", async (tx) => {
                if (!writable(epoch)) {
                    return;
                }
                await tx.store("workspace_catalog").put({ key: CATALOG_RECORD_KEY, value: snapshot });
            });
        };
        try {
            await write(db);
        } catch (error) {
            if (isInvalidStateError(error)) {
                const reopened = await database.open();
                if (reopened !== null) {
                    try {
                        await write(reopened);
                    } catch (retryError) {
                        logger.warn("IndexedDB catalog cache put retry failed", retryError);
                    }
                }
                return;
            }
            const quota = isQuotaExceededError(error);
            if (quota && onQuotaPressure !== undefined) {
                try {
                    const freed = await onQuotaPressure();
                    if (freed) {
                        await write(db);
                        return;
                    }
                    logger.warn("Catalog quota pressure did not free space", error);
                } catch (retryError) {
                    logger.warn("Catalog quota pressure failed", retryError);
                }
            } else {
                logger.warn("IndexedDB catalog cache put failed", error);
            }
            database.degrade(quota ? "quota_exceeded" : "error");
        }
    };

    return {
        clearMemory: () => {
            memory = null;
        },
        get,
        put,
    };
}
