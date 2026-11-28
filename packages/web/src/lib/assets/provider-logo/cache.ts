import { createLazyDatabase, isInvalidStateError, isQuotaExceededError, type LazyDatabase } from "@/lib/indexeddb";

import { Log } from "../../log";
import {
    parseProviderId,
    parseProviderLogoRow,
    PROVIDER_LOGO_SCHEMA,
    PROVIDER_LOGO_STORE,
    type ProviderId,
    type ProviderLogoRow,
    type ProviderLogoStores,
} from "./schema";
import { isPlaceholderProviderSvg } from "./svg";
import {
    PROVIDER_LOGO_RETRY_MS,
    PROVIDER_LOGO_TTL_MS,
    type ProviderLogoCache,
    type ProviderLogoCacheOptions,
    type ProviderLogoState,
} from "./types";

/** Runtime options after the database choice is made. */
export type ProviderLogoRuntimeOptions = Omit<ProviderLogoCacheOptions, "database" | "databaseOptions">;

interface MemoryEntry {
    readonly expiresAtMs: number;
    readonly state: ProviderLogoState;
}

/** Creates the public provider logo cache over its own asset database. */
export function createProviderLogoCache(options: ProviderLogoCacheOptions = {}): ProviderLogoCache {
    const { database, databaseOptions, ...cacheOptions } = options;
    const handle = database ?? createLazyDatabase(PROVIDER_LOGO_SCHEMA, databaseOptions);
    return createProviderLogoCacheOverDatabase(handle, cacheOptions);
}

/** Creates the cache over an existing lazy database; used by tests. */
export function createProviderLogoCacheOverDatabase(
    database: LazyDatabase<ProviderLogoStores>,
    options: ProviderLogoRuntimeOptions = {},
): ProviderLogoCache {
    const fetchImpl =
        options.fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
    const nowMs = options.nowMs ?? (() => Date.now());
    const ttlMs = options.ttlMs ?? PROVIDER_LOGO_TTL_MS;
    const retryMs = options.retryMs ?? PROVIDER_LOGO_RETRY_MS;
    const memory = new Map<ProviderId, MemoryEntry>();
    const inFlight = new Map<ProviderId, Promise<ProviderLogoState>>();
    let clearGeneration = 0;
    const clearTokens = new Map<ProviderId, number>();
    const currentToken = (id: ProviderId): number => clearTokens.get(id) ?? 0;
    const isCurrent = (id: ProviderId, generation: number, token: number): boolean =>
        generation === clearGeneration && currentToken(id) === token;

    const getCached = (provider: string): null | ProviderLogoState => {
        const id = parseProviderId(provider);
        if (id === null) {
            return { kind: "missing" };
        }
        const entry = memory.get(id);
        if (entry === undefined) {
            return null;
        }
        if (nowMs() >= entry.expiresAtMs) {
            memory.delete(id);
            return null;
        }
        return entry.state;
    };

    const readPersisted = async (id: ProviderId): Promise<MemoryEntry | null> => {
        const db = await database.open();
        if (db === null) {
            return null;
        }
        try {
            const row = await db.run([PROVIDER_LOGO_STORE], "readwrite", async (tx) => {
                const store = tx.store("provider_logo");
                const raw = await store.get(id);
                if (raw === undefined) {
                    return null;
                }
                const parsed = parseProviderLogoRow(raw);
                if (parsed === null || parsed.provider !== id) {
                    await store.delete(id);
                    return null;
                }
                return parsed;
            });
            if (row === null || row.expiresAtMs <= nowMs()) {
                return null;
            }
            return {
                expiresAtMs: row.expiresAtMs,
                state: row.kind === "svg" ? { kind: "svg", svg: row.svg } : { kind: "missing" },
            };
        } catch (error) {
            Log.warn("Provider logo cache read failed", error);
            database.degrade(isQuotaExceededError(error) ? "quota_exceeded" : "error");
            return null;
        }
    };

    const persist = async (
        id: ProviderId,
        state: ProviderLogoState,
        expiresAtMs: number,
        isStillCurrent: () => boolean,
    ): Promise<void> => {
        const db = await database.open();
        if (db === null) {
            return;
        }
        const row: ProviderLogoRow =
            state.kind === "svg"
                ? { expiresAtMs, kind: "svg", provider: id, svg: state.svg }
                : { expiresAtMs, kind: "missing", provider: id };
        try {
            await db.run([PROVIDER_LOGO_STORE], "readwrite", async (tx) => {
                if (!isStillCurrent()) {
                    return;
                }
                await tx.store("provider_logo").put(row);
            });
        } catch (error) {
            Log.warn("Provider logo cache write failed", error);
            database.degrade(isQuotaExceededError(error) ? "quota_exceeded" : "error");
        }
    };

    const fetchLogo = async (id: ProviderId): Promise<ProviderLogoState> => {
        if (fetchImpl === null) {
            return { kind: "missing" };
        }
        try {
            const response = await fetchImpl(`https://models.dev/logos/${encodeURIComponent(id)}.svg`, {
                credentials: "omit",
                headers: { Accept: "image/svg+xml" },
            });
            if (!response.ok) {
                return { kind: "missing" };
            }
            const svg = await response.text();
            if (!svg.includes("<svg") || isPlaceholderProviderSvg(svg)) {
                return { kind: "missing" };
            }
            return { kind: "svg", svg };
        } catch (error) {
            Log.warn("Provider logo fetch failed", error);
            return { kind: "missing" };
        }
    };

    const load = async (provider: string): Promise<ProviderLogoState> => {
        const id = parseProviderId(provider);
        if (id === null) {
            return { kind: "missing" };
        }
        const cached = getCached(id);
        if (cached !== null) {
            return cached;
        }
        const existing = inFlight.get(id);
        if (existing !== undefined) {
            return existing;
        }
        const generation = clearGeneration;
        const token = currentToken(id);
        const isStillCurrent = (): boolean => isCurrent(id, generation, token);
        const promise = (async (): Promise<ProviderLogoState> => {
            try {
                const persisted = await readPersisted(id);
                if (persisted !== null && isStillCurrent()) {
                    memory.set(id, persisted);
                    return persisted.state;
                }
                const state = await fetchLogo(id);
                if (!isStillCurrent()) {
                    return state;
                }
                const expiresAtMs = nowMs() + (state.kind === "svg" ? ttlMs : retryMs);
                memory.set(id, { expiresAtMs, state });
                await persist(id, state, expiresAtMs, isStillCurrent);
                return state;
            } finally {
                inFlight.delete(id);
            }
        })();
        inFlight.set(id, promise);
        return promise;
    };

    const clear = async (provider: string): Promise<void> => {
        const id = parseProviderId(provider);
        if (id === null) {
            return;
        }
        clearTokens.set(id, currentToken(id) + 1);
        memory.delete(id);
        const deleteRow = async (): Promise<void> => {
            const db = await database.open();
            if (db === null) {
                return;
            }
            await db.run([PROVIDER_LOGO_STORE], "readwrite", async (tx) => {
                await tx.store("provider_logo").delete(id);
            });
        };
        try {
            await deleteRow();
        } catch (error) {
            if (isInvalidStateError(error)) {
                try {
                    await deleteRow();
                    return;
                } catch (retryError) {
                    Log.warn("Provider logo cache clear retry failed", retryError);
                    return;
                }
            }
            Log.warn("Provider logo cache clear failed", error);
            database.degrade(isQuotaExceededError(error) ? "quota_exceeded" : "error");
        }
    };

    const clearAll = async (): Promise<void> => {
        clearGeneration += 1;
        clearTokens.clear();
        memory.clear();
        const clearStore = async (): Promise<void> => {
            const db = await database.open();
            if (db === null) {
                return;
            }
            await db.run([PROVIDER_LOGO_STORE], "readwrite", async (tx) => {
                await tx.store("provider_logo").clear();
            });
        };
        try {
            await clearStore();
        } catch (error) {
            if (isInvalidStateError(error)) {
                try {
                    await clearStore();
                    return;
                } catch (retryError) {
                    Log.warn("Provider logo cache clearAll retry failed", retryError);
                    return;
                }
            }
            Log.warn("Provider logo cache clearAll failed", error);
            database.degrade(isQuotaExceededError(error) ? "quota_exceeded" : "error");
        }
    };

    return { clear, clearAll, getCached, load };
}
