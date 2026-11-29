import type { FileEntry } from "@earendil-works/pi-coding-agent";
import type { IDBPTransaction } from "idb";

import {
    type EntriesVersion,
    isRecord,
    parseSessionId,
    type SessionId,
    type SessionPrefixAnchor,
} from "@pivia/protocol";

import { type DatabaseTransactionOutcome, isInvalidStateError, isQuotaExceededError } from "@/lib/indexeddb";

import type { CacheDatabase } from "../database";
import type { CacheStores } from "../schema";
import type { CacheFallbackReason, CacheLifecycle, ClockOptions } from "../shared";
import type {
    CachedSessionSnapshot,
    SessionCache,
    SessionCacheBudgetOptions,
    SessionCacheMeta,
    SessionCacheWriteOutcome,
} from "./types";

import { Log } from "../../log";
import { parseSessionCacheMeta, parseSessionEntryRows, SESSION_STORE, SESSION_STORES } from "./schema";

/** Session cache with the lifecycle hooks the app cache owns. */
export interface IndexedDbSessionCache extends SessionCache {
    /** Drops the in-memory mirror without touching IndexedDB. */
    clearMemory(): void;
    /** Evicts every cached session except `keepSessionId` and `protectedSessionIds`; used on quota pressure. */
    evictAllExcept(keepSessionId: null | SessionId): Promise<void>;
    /** Evicts up to `count` least-recently-used sessions, skipping protected ids, and returns how many were removed. */
    evictOldest(count: number): Promise<number>;
}

/** Options for {@link createSessionCache}. */
export interface SessionCacheOptions extends ClockOptions, SessionCacheBudgetOptions {
    readonly lifecycle?: CacheLifecycle | undefined;
    readonly logger?: Log | undefined;
}

const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_SESSIONS = 80;
const ENFORCE_LIMITS_BYTE_THRESHOLD = 256 * 1024;

interface AppendOnceResult {
    readonly addedBytes: number;
    readonly baseMeta: null | SessionCacheMeta;
    readonly nextMeta: null | SessionCacheMeta;
    readonly outcome: SessionCacheWriteOutcome;
}

type EvictionCheckState = { readonly kind: "clean" } | { readonly kind: "dirty"; readonly pendingBytes: number };

interface ReplaceOnceResult {
    readonly meta: null | SessionCacheMeta;
    readonly outcome: SessionCacheWriteOutcome;
}

interface SessionState {
    readonly entries: FileEntry[];
    readonly meta: SessionCacheMeta;
}

type SessionTransaction = IDBPTransaction<CacheStores, typeof SESSION_STORES, "readwrite">;

/** Creates the row-level session entries cache over the shared lazy database. */
export function createSessionCache(database: CacheDatabase, options: SessionCacheOptions = {}): IndexedDbSessionCache {
    const logger = options.logger ?? Log;
    const nowMs = options.nowMs ?? (() => Date.now());
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    const protectedSessionIds = options.protectedSessionIds;
    const lifecycle = options.lifecycle;

    const memory = new Map<SessionId, SessionState>();
    let evictionCheck: EvictionCheckState = { kind: "clean" };

    const isOpen = (): boolean => lifecycle?.isOpen() ?? true;
    const currentGeneration = (): number => lifecycle?.generation() ?? 0;
    const writable = (epoch: number): boolean => isOpen() && currentGeneration() === epoch;

    const getProtectedIds = (): Set<SessionId> => {
        if (protectedSessionIds === undefined) {
            return new Set();
        }
        try {
            return new Set(protectedSessionIds());
        } catch (error) {
            logger.warn("Protected session id provider failed", error);
            return new Set();
        }
    };

    const fallbackReasonFor = (error: unknown): CacheFallbackReason =>
        isQuotaExceededError(error) ? "quota_exceeded" : "error";

    const memoryFallbackReason = async (): Promise<CacheFallbackReason> => {
        const status = await database.status();
        return status.kind === "memory" ? status.reason : "error";
    };

    const getMemory = (sessionId: SessionId): CachedSessionSnapshot | null => {
        const state = memory.get(sessionId);
        if (state === undefined) {
            return null;
        }
        const last = state.entries.at(-1);
        if (
            state.entries.length !== state.meta.entryCount ||
            state.entries[0]?.type !== "session" ||
            state.entries[0].id !== sessionId ||
            last?.id !== state.meta.lastEntryId
        ) {
            memory.delete(sessionId);
            return null;
        }
        const meta: SessionCacheMeta = { ...state.meta, lastAccessedAtMs: nowMs() };
        memory.set(sessionId, { entries: state.entries, meta });
        return { entries: [...state.entries], meta };
    };

    const enforceMemoryLimits = (keepSessionId: SessionId): void => {
        const protectedSet = getProtectedIds();
        let totalBytes = 0;
        for (const state of memory.values()) {
            totalBytes += state.meta.estimatedBytes;
        }
        let count = memory.size;
        if (count <= maxSessions && totalBytes <= maxBytes) {
            return;
        }
        const candidates = [...memory.entries()]
            .filter(([id]) => id !== keepSessionId && !protectedSet.has(id))
            .sort((a, b) => a[1].meta.lastAccessedAtMs - b[1].meta.lastAccessedAtMs);
        for (const [id, state] of candidates) {
            if (count <= maxSessions && totalBytes <= maxBytes) {
                break;
            }
            memory.delete(id);
            count -= 1;
            totalBytes -= state.meta.estimatedBytes;
        }
    };

    const rememberSession = (sessionId: SessionId, meta: SessionCacheMeta, entries: readonly FileEntry[]): void => {
        if (!isOpen()) {
            return;
        }
        memory.set(sessionId, { entries: [...entries], meta });
        enforceMemoryLimits(sessionId);
    };

    const rememberAppend = (
        sessionId: SessionId,
        base: SessionCacheMeta,
        next: SessionCacheMeta,
        entries: readonly FileEntry[],
    ): void => {
        if (!isOpen()) {
            return;
        }
        const mirrored = memory.get(sessionId);
        if (
            mirrored === undefined ||
            mirrored.meta.entriesVersion !== base.entriesVersion ||
            mirrored.meta.entryCount !== base.entryCount ||
            mirrored.meta.lastEntryId !== base.lastEntryId
        ) {
            return;
        }
        memory.set(sessionId, { entries: [...mirrored.entries, ...entries], meta: next });
        enforceMemoryLimits(sessionId);
    };

    const appendMemory = (
        sessionId: SessionId,
        anchor: SessionPrefixAnchor,
        entries: readonly FileEntry[],
        reason: CacheFallbackReason,
    ): SessionCacheWriteOutcome => {
        if (!isOpen()) {
            return { kind: "skipped-stale" };
        }
        const state = memory.get(sessionId);
        if (state === undefined) {
            return { kind: "skipped-stale" };
        }
        if (
            state.meta.entriesVersion !== anchor.entriesVersion ||
            state.meta.entryCount !== anchor.afterCount ||
            state.meta.lastEntryId !== anchor.afterEntryId
        ) {
            return { kind: "skipped-stale" };
        }
        const lastEntry = entries.at(-1);
        if (entries.length === 0 || lastEntry?.id === undefined) {
            return { kind: "skipped-stale" };
        }
        const addedBytes = estimateEntriesBytes(entries);
        const nextEntries = [...state.entries, ...entries];
        const nextMeta: SessionCacheMeta = {
            ...state.meta,
            entryCount: nextEntries.length,
            estimatedBytes: state.meta.estimatedBytes + addedBytes,
            lastAccessedAtMs: nowMs(),
            lastEntryId: lastEntry.id,
        };
        memory.set(sessionId, { entries: nextEntries, meta: nextMeta });
        enforceMemoryLimits(sessionId);
        return { kind: "memory-fallback", reason };
    };

    const replaceMemory = (
        sessionId: SessionId,
        entriesVersion: EntriesVersion,
        entries: readonly FileEntry[],
        reason: CacheFallbackReason,
    ): SessionCacheWriteOutcome => {
        if (!isOpen()) {
            return { kind: "skipped-stale" };
        }
        const header = entries[0];
        if (header === undefined || header.type !== "session" || header.id !== sessionId) {
            throw new TypeError("replaceEntries requires the session header first with a matching id.");
        }
        const lastEntry = entries.at(-1);
        if (lastEntry?.id === undefined) {
            return { kind: "skipped-stale" };
        }
        const existing = memory.get(sessionId);
        if (
            existing !== undefined &&
            existing.meta.entriesVersion === entriesVersion &&
            entries.length <= existing.meta.entryCount
        ) {
            const samePrefix = entries.every((entry, index) => existing.entries[index]?.id === entry.id);
            if (samePrefix) {
                return { kind: "skipped-stale" };
            }
        }
        const meta: SessionCacheMeta = {
            entriesVersion,
            entryCount: entries.length,
            estimatedBytes: estimateEntriesBytes(entries),
            lastAccessedAtMs: nowMs(),
            lastEntryId: lastEntry.id,
            sessionId,
        };
        memory.set(sessionId, { entries: [...entries], meta });
        enforceMemoryLimits(sessionId);
        return { kind: "memory-fallback", reason };
    };

    const deleteSessionRecords = async (transaction: SessionTransaction, sessionId: SessionId): Promise<void> => {
        await transaction.objectStore(SESSION_STORE.sessionMeta).delete(sessionId);
        await transaction.objectStore(SESSION_STORE.sessionEntries).delete(sessionEntryRange(sessionId));
    };

    const readAllMetas = async (): Promise<DatabaseTransactionOutcome<SessionCacheMeta[]>> => {
        return database.run(SESSION_STORES, "readwrite", async (tx) => {
            const raw = await tx.objectStore(SESSION_STORE.sessionMeta).getAll();
            const valid: SessionCacheMeta[] = [];
            const corruptIds: SessionId[] = [];
            for (const item of raw) {
                const meta = parseSessionCacheMeta(item);
                if (meta !== null) {
                    valid.push(meta);
                } else if (isRecord(item)) {
                    const sessionId = parseSessionId(item.sessionId);
                    if (sessionId !== null) {
                        corruptIds.push(sessionId);
                    }
                }
            }
            for (const sessionId of corruptIds) {
                await deleteSessionRecords(tx, sessionId);
            }
            return valid;
        });
    };

    const enforceLimits = async (keepSessionId: SessionId): Promise<void> => {
        if (!isOpen()) {
            return;
        }
        const outcome = await readAllMetas();
        if (outcome.kind === "memory") {
            return;
        }
        const valid = outcome.result;
        const protectedSet = getProtectedIds();
        let totalBytes = 0;
        for (const meta of valid) {
            totalBytes += meta.estimatedBytes;
        }
        let count = valid.length;
        if (count <= maxSessions && totalBytes <= maxBytes) {
            return;
        }
        const candidates = valid
            .filter((meta) => meta.sessionId !== keepSessionId && !protectedSet.has(meta.sessionId))
            .sort((a, b) => a.lastAccessedAtMs - b.lastAccessedAtMs);
        const evicted: SessionCacheMeta[] = [];
        for (const meta of candidates) {
            if (count <= maxSessions && totalBytes <= maxBytes) {
                break;
            }
            evicted.push(meta);
            count -= 1;
            totalBytes -= meta.estimatedBytes;
        }
        if (evicted.length === 0) {
            return;
        }
        await database.run(SESSION_STORES, "readwrite", async (tx) => {
            for (const meta of evicted) {
                await deleteSessionRecords(tx, meta.sessionId);
            }
        });
        for (const meta of evicted) {
            memory.delete(meta.sessionId);
        }
    };

    const evictAllExcept = async (keepSessionId: null | SessionId): Promise<void> => {
        if (!isOpen()) {
            return;
        }
        const protectedSet = getProtectedIds();
        for (const id of [...memory.keys()]) {
            if (id !== keepSessionId && !protectedSet.has(id)) {
                memory.delete(id);
            }
        }
        const outcome = await readAllMetas();
        if (outcome.kind === "memory") {
            return;
        }
        const valid = outcome.result;
        const toDelete = valid.filter((meta) => meta.sessionId !== keepSessionId && !protectedSet.has(meta.sessionId));
        if (toDelete.length === 0) {
            return;
        }
        await database.run(SESSION_STORES, "readwrite", async (tx) => {
            for (const meta of toDelete) {
                await deleteSessionRecords(tx, meta.sessionId);
            }
        });
        for (const meta of toDelete) {
            memory.delete(meta.sessionId);
        }
    };

    const evictOldest = async (count: number): Promise<number> => {
        if (!isOpen() || count <= 0) {
            return 0;
        }
        const protectedSet = getProtectedIds();
        const outcome = await readAllMetas();
        if (outcome.kind === "memory") {
            const candidates = [...memory.entries()]
                .filter(([id]) => !protectedSet.has(id))
                .sort((a, b) => a[1].meta.lastAccessedAtMs - b[1].meta.lastAccessedAtMs)
                .slice(0, count);
            for (const [id] of candidates) {
                memory.delete(id);
            }
            return candidates.length;
        }
        const valid = outcome.result;
        const candidates = valid
            .filter((meta) => !protectedSet.has(meta.sessionId))
            .sort((a, b) => a.lastAccessedAtMs - b.lastAccessedAtMs)
            .slice(0, count);
        if (candidates.length === 0) {
            return 0;
        }
        await database.run(SESSION_STORES, "readwrite", async (tx) => {
            for (const meta of candidates) {
                await deleteSessionRecords(tx, meta.sessionId);
            }
        });
        for (const meta of candidates) {
            memory.delete(meta.sessionId);
        }
        return candidates.length;
    };

    const readFromDb = async (
        sessionId: SessionId,
    ): Promise<DatabaseTransactionOutcome<CachedSessionSnapshot | null>> => {
        return database.run(SESSION_STORES, "readwrite", async (tx) => {
            const metaStore = tx.objectStore(SESSION_STORE.sessionMeta);
            const entriesStore = tx.objectStore(SESSION_STORE.sessionEntries);
            const metaRaw = await metaStore.get(sessionId);
            if (metaRaw === undefined) {
                return null;
            }
            const meta = parseSessionCacheMeta(metaRaw);
            if (meta === null) {
                await deleteSessionRecords(tx, sessionId);
                return null;
            }
            const rowsRaw = await entriesStore.getAll(sessionEntryRange(sessionId));
            const rows = parseSessionEntryRows(rowsRaw, sessionId);
            const last = rows?.at(-1)?.entry;
            if (
                rows === null ||
                rows.length !== meta.entryCount ||
                rows[0]?.entry.type !== "session" ||
                rows[0].entry.id !== sessionId ||
                last?.id !== meta.lastEntryId
            ) {
                await deleteSessionRecords(tx, sessionId);
                return null;
            }
            const updatedMeta: SessionCacheMeta = { ...meta, lastAccessedAtMs: nowMs() };
            await metaStore.put(updatedMeta);
            return { entries: rows.map((row) => row.entry), meta: updatedMeta };
        });
    };

    const get = async (sessionId: SessionId): Promise<CachedSessionSnapshot | null> => {
        if (!isOpen()) {
            return getMemory(sessionId);
        }
        const epoch = currentGeneration();

        const apply = (snapshot: CachedSessionSnapshot | null): CachedSessionSnapshot | null => {
            if (!writable(epoch)) {
                return getMemory(sessionId);
            }
            if (snapshot === null) {
                memory.delete(sessionId);
                return null;
            }
            rememberSession(sessionId, snapshot.meta, snapshot.entries);
            return snapshot;
        };

        const read = async (): Promise<CachedSessionSnapshot | null> => {
            const outcome = await readFromDb(sessionId);
            if (outcome.kind === "memory") {
                return getMemory(sessionId);
            }
            return apply(outcome.result);
        };

        try {
            return await read();
        } catch (error) {
            if (isInvalidStateError(error)) {
                try {
                    return await read();
                } catch (retryError) {
                    logger.warn("IndexedDB session cache get retry failed", retryError);
                    return getMemory(sessionId);
                }
            }
            logger.warn("IndexedDB session cache get failed; using memory", error);
            database.degrade(fallbackReasonFor(error));
            return getMemory(sessionId);
        }
    };

    const appendOnce = async (
        sessionId: SessionId,
        anchor: SessionPrefixAnchor,
        entries: readonly FileEntry[],
        epoch: number,
    ): Promise<DatabaseTransactionOutcome<AppendOnceResult>> => {
        const outcome = await database.run(SESSION_STORES, "readwrite", async (tx): Promise<AppendOnceResult> => {
            if (!writable(epoch)) {
                return {
                    addedBytes: 0,
                    baseMeta: null,
                    nextMeta: null,
                    outcome: { kind: "skipped-stale" },
                };
            }
            const metaStore = tx.objectStore(SESSION_STORE.sessionMeta);
            const entriesStore = tx.objectStore(SESSION_STORE.sessionEntries);
            const existing = parseSessionCacheMeta(await metaStore.get(sessionId));
            if (
                existing === null ||
                existing.entriesVersion !== anchor.entriesVersion ||
                existing.entryCount !== anchor.afterCount ||
                existing.lastEntryId !== anchor.afterEntryId
            ) {
                return {
                    addedBytes: 0,
                    baseMeta: null,
                    nextMeta: null,
                    outcome: { kind: "skipped-stale" },
                };
            }
            const lastEntry = entries.at(-1);
            if (lastEntry?.id === undefined) {
                return {
                    addedBytes: 0,
                    baseMeta: null,
                    nextMeta: null,
                    outcome: { kind: "skipped-stale" },
                };
            }
            const nextCount = existing.entryCount + entries.length;
            const writes: Promise<unknown>[] = [];
            let addedBytes = 0;
            for (let offset = 0; offset < entries.length; offset += 1) {
                const entry = entries[offset];
                if (entry === undefined) {
                    continue;
                }
                addedBytes += entryBytes(entry);
                writes.push(entriesStore.put({ entry, index: existing.entryCount + offset, sessionId }));
            }
            await Promise.all(writes);
            const nextMeta: SessionCacheMeta = {
                entriesVersion: existing.entriesVersion,
                entryCount: nextCount,
                estimatedBytes: existing.estimatedBytes + addedBytes,
                lastAccessedAtMs: nowMs(),
                lastEntryId: lastEntry.id,
                sessionId,
            };
            await metaStore.put(nextMeta);
            return { addedBytes, baseMeta: existing, nextMeta, outcome: { kind: "written" } };
        });
        if (outcome.kind === "memory") {
            return outcome;
        }
        const result = outcome.result;
        if (result.outcome.kind === "written") {
            if (result.baseMeta !== null && result.nextMeta !== null) {
                rememberAppend(sessionId, result.baseMeta, result.nextMeta, entries);
            }
            const check = advanceEvictionCheck(evictionCheck, result.addedBytes);
            evictionCheck = check.state;
            if (check.enforce) {
                await enforceLimits(sessionId);
            }
        }
        return { kind: "completed", result };
    };

    const appendEntries = async (
        sessionId: SessionId,
        anchor: SessionPrefixAnchor,
        entries: readonly FileEntry[],
    ): Promise<SessionCacheWriteOutcome> => {
        if (entries.length === 0 || !isOpen()) {
            return { kind: "skipped-stale" };
        }
        const epoch = currentGeneration();
        const appendWithMemory = async (): Promise<SessionCacheWriteOutcome> => {
            const outcome = await appendOnce(sessionId, anchor, entries, epoch);
            if (outcome.kind === "memory") {
                return appendMemory(sessionId, anchor, entries, await memoryFallbackReason());
            }
            return outcome.result.outcome;
        };
        try {
            return await appendWithMemory();
        } catch (error) {
            if (isInvalidStateError(error)) {
                try {
                    return await appendWithMemory();
                } catch (retryError) {
                    logger.warn("IndexedDB session append retry failed", retryError);
                    return appendMemory(sessionId, anchor, entries, await memoryFallbackReason());
                }
            }
            if (isQuotaExceededError(error)) {
                try {
                    await evictAllExcept(sessionId);
                    return await appendWithMemory();
                } catch (retryError) {
                    logger.warn("IndexedDB session append quota retry failed", retryError);
                }
            } else {
                logger.warn("IndexedDB session append failed", error);
            }
            database.degrade(fallbackReasonFor(error));
            return appendMemory(sessionId, anchor, entries, await memoryFallbackReason());
        }
    };

    const replaceOnce = async (
        sessionId: SessionId,
        entriesVersion: EntriesVersion,
        entries: readonly FileEntry[],
        epoch: number,
    ): Promise<DatabaseTransactionOutcome<ReplaceOnceResult>> => {
        const lastEntry = entries.at(-1);
        if (lastEntry?.id === undefined) {
            return { kind: "completed", result: { meta: null, outcome: { kind: "skipped-stale" } } };
        }
        const outcome = await database.run(SESSION_STORES, "readwrite", async (tx): Promise<ReplaceOnceResult> => {
            if (!writable(epoch)) {
                return { meta: null, outcome: { kind: "skipped-stale" } };
            }
            const metaStore = tx.objectStore(SESSION_STORE.sessionMeta);
            const entriesStore = tx.objectStore(SESSION_STORE.sessionEntries);
            const existing = parseSessionCacheMeta(await metaStore.get(sessionId));
            if (
                existing !== null &&
                existing.entriesVersion === entriesVersion &&
                entries.length <= existing.entryCount
            ) {
                const prefixRows = parseSessionEntryRows(
                    await entriesStore.getAll(sessionPrefixRange(sessionId, entries.length)),
                    sessionId,
                );
                if (
                    prefixRows !== null &&
                    prefixRows.length === entries.length &&
                    prefixRows.every((row, index) => row.entry.id === entries[index]?.id)
                ) {
                    return { meta: null, outcome: { kind: "skipped-stale" } };
                }
            }
            await entriesStore.delete(sessionEntryRange(sessionId));
            const writes: Promise<unknown>[] = [];
            for (let index = 0; index < entries.length; index += 1) {
                const entry = entries[index];
                if (entry === undefined) {
                    continue;
                }
                writes.push(entriesStore.put({ entry, index, sessionId }));
            }
            await Promise.all(writes);
            const meta: SessionCacheMeta = {
                entriesVersion,
                entryCount: entries.length,
                estimatedBytes: estimateEntriesBytes(entries),
                lastAccessedAtMs: nowMs(),
                lastEntryId: lastEntry.id,
                sessionId,
            };
            await metaStore.put(meta);
            return { meta, outcome: { kind: "written" } };
        });
        if (outcome.kind === "memory") {
            return outcome;
        }
        const result = outcome.result;
        if (result.outcome.kind === "written" && result.meta !== null) {
            rememberSession(sessionId, result.meta, entries);
            evictionCheck = { kind: "clean" };
            await enforceLimits(sessionId);
        }
        return { kind: "completed", result };
    };

    const replaceEntries = async (
        sessionId: SessionId,
        entriesVersion: EntriesVersion,
        entries: readonly FileEntry[],
    ): Promise<SessionCacheWriteOutcome> => {
        if (entries.length === 0) {
            throw new RangeError("replaceEntries requires at least the session header.");
        }
        const header = entries[0];
        if (header === undefined || header.type !== "session" || header.id !== sessionId) {
            throw new TypeError("replaceEntries requires the session header first with a matching id.");
        }
        if (!isOpen()) {
            return { kind: "skipped-stale" };
        }
        const epoch = currentGeneration();
        const replaceWithMemory = async (): Promise<SessionCacheWriteOutcome> => {
            const outcome = await replaceOnce(sessionId, entriesVersion, entries, epoch);
            if (outcome.kind === "memory") {
                return replaceMemory(sessionId, entriesVersion, entries, await memoryFallbackReason());
            }
            return outcome.result.outcome;
        };
        try {
            return await replaceWithMemory();
        } catch (error) {
            if (isInvalidStateError(error)) {
                try {
                    return await replaceWithMemory();
                } catch (retryError) {
                    logger.warn("IndexedDB session replace retry failed", retryError);
                    return replaceMemory(sessionId, entriesVersion, entries, await memoryFallbackReason());
                }
            }
            if (isQuotaExceededError(error)) {
                try {
                    await evictAllExcept(sessionId);
                    return await replaceWithMemory();
                } catch (retryError) {
                    logger.warn("IndexedDB session replace quota retry failed", retryError);
                }
            } else {
                logger.warn("IndexedDB session replace failed", error);
            }
            database.degrade(fallbackReasonFor(error));
            return replaceMemory(sessionId, entriesVersion, entries, await memoryFallbackReason());
        }
    };

    const removeSession = async (sessionId: SessionId): Promise<void> => {
        memory.delete(sessionId);
        if (!isOpen()) {
            return;
        }
        const deleteFromDb = (): Promise<DatabaseTransactionOutcome<void>> =>
            database.run(SESSION_STORES, "readwrite", async (tx) => {
                await deleteSessionRecords(tx, sessionId);
            });
        try {
            const outcome = await deleteFromDb();
            if (outcome.kind === "memory") {
                return;
            }
        } catch (error) {
            if (isInvalidStateError(error)) {
                try {
                    await deleteFromDb();
                    return;
                } catch (retryError) {
                    logger.warn("IndexedDB session cache delete retry failed", retryError);
                    return;
                }
            }
            logger.warn("IndexedDB session cache delete failed", error);
            if (!isQuotaExceededError(error)) {
                database.degrade("error");
            }
        }
    };

    return {
        appendEntries,
        clearMemory: () => {
            memory.clear();
            evictionCheck = { kind: "clean" };
        },
        delete: removeSession,
        evictAllExcept,
        evictOldest,
        get,
        replaceEntries,
    };
}

function advanceEvictionCheck(
    state: EvictionCheckState,
    addedBytes: number,
): { readonly enforce: boolean; readonly state: EvictionCheckState } {
    const pendingBytes = (state.kind === "clean" ? 0 : state.pendingBytes) + Math.max(0, addedBytes);
    if (pendingBytes >= ENFORCE_LIMITS_BYTE_THRESHOLD) {
        return { enforce: true, state: { kind: "clean" } };
    }
    return { enforce: false, state: { kind: "dirty", pendingBytes } };
}

/**
 * Bytes one entry occupies in IndexedDB.
 *
 * IndexedDB stores strings as UTF-16, so one code unit costs two bytes. Counting the serialized
 * length alone would let the cache grow to twice the documented budget before eviction starts.
 */
function entryBytes(entry: FileEntry): number {
    return JSON.stringify(entry).length * 2;
}

function estimateEntriesBytes(entries: readonly FileEntry[]): number {
    let bytes = 0;
    for (const entry of entries) {
        bytes += entryBytes(entry);
    }
    return bytes;
}

function sessionEntryRange(sessionId: SessionId): IDBKeyRange {
    return IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);
}

function sessionPrefixRange(sessionId: SessionId, entryCount: number): IDBKeyRange {
    return IDBKeyRange.bound([sessionId, 0], [sessionId, entryCount - 1]);
}
