import type { HostId, SessionId } from "@pivia/protocol";

import type { CacheExecutor } from "../storage/executor";

import { estimateEntriesBytes, parseSessionEntryRecord, parseSessionMetaRecord } from "../core/codec";
import { extractResumeCursor, reduceTranscript } from "../core/transcript";
import { sessionEntriesKeyRange, type SessionMetaRecord } from "../storage/schema";
import {
    type ApplyTranscriptResult,
    type CachedSessionEntry,
    type CachedSessionSnapshot,
    type CacheReadResult,
    type InlineSessionTranscript,
    type SessionCache,
    sessionCompositeKey,
    type SessionResumeCursor,
} from "../types";

/** Configuration for {@link SessionRepository}. */
export interface SessionRepositoryOptions {
    readonly nowMs: () => number;
}

interface LoadedSession {
    readonly meta: SessionMetaRecord;
    readonly snapshot: CachedSessionSnapshot;
}

/**
 * Host-scoped {@link SessionCache} repository backed by {@link CacheExecutor}.
 *
 * Serializes mutations per `(hostId, sessionId)` so concurrent transcript arrivals execute in order.
 */
export class SessionRepository implements SessionCache {
    readonly #executor: CacheExecutor;
    readonly #nowMs: () => number;
    readonly #writeQueues = new Map<string, Promise<unknown>>();

    constructor(executor: CacheExecutor, options: SessionRepositoryOptions) {
        this.#executor = executor;
        this.#nowMs = options.nowMs;
    }

    /** Reduces an inline transcript snapshot or delta and persists it under `(hostId, sessionId)`. */
    async applyTranscript(
        hostId: HostId,
        sessionId: SessionId,
        transcript: InlineSessionTranscript,
    ): Promise<ApplyTranscriptResult> {
        return this.#enqueue(hostId, sessionId, async () => {
            const now = this.#nowMs();
            if (transcript.mode === "full") {
                return this.#applyFull(hostId, sessionId, transcript, now);
            }
            return this.#applyAppended(hostId, sessionId, transcript, now);
        });
    }

    /** Deletes both metadata and entry rows for `(hostId, sessionId)`. */
    async deleteSession(hostId: HostId, sessionId: SessionId): Promise<void> {
        await this.#enqueue(hostId, sessionId, async () => {
            await this.#executor.write(["sessionMeta", "sessionEntries"], async (tx) => {
                await Promise.all([
                    tx.objectStore("sessionMeta").delete([hostId, sessionId]),
                    tx.objectStore("sessionEntries").delete(sessionEntriesKeyRange(hostId, sessionId)),
                ]);
            });
        });
    }

    /** Reads only the lightweight metadata row to derive the resume cursor in O(1). */
    async readCursor(hostId: HostId, sessionId: SessionId): Promise<null | SessionResumeCursor> {
        const outcome = await this.#executor.read(["sessionMeta"], async (tx) =>
            tx.objectStore("sessionMeta").get([hostId, sessionId]),
        );
        if (outcome.kind === "disabled") {
            return null;
        }
        const meta = parseSessionMetaRecord(outcome.value);
        if (meta === null || meta.lastEntryId === null) {
            return null;
        }
        return {
            entriesVersion: meta.entriesVersion,
            since: meta.lastEntryId,
        };
    }

    /** Reads the full cached transcript snapshot and refreshes `lastAccessedAtMs` on a hit. */
    async readSession(hostId: HostId, sessionId: SessionId): Promise<CacheReadResult<CachedSessionSnapshot>> {
        const loaded = await this.#loadSession(hostId, sessionId);
        if (loaded === null) {
            return { kind: "miss" };
        }
        const now = this.#nowMs();
        if (now > loaded.meta.lastAccessedAtMs) {
            await this.#executor.write(["sessionMeta"], async (tx) => {
                const store = tx.objectStore("sessionMeta");
                const current = parseSessionMetaRecord(await store.get([hostId, sessionId]));
                if (current !== null && now > current.lastAccessedAtMs) {
                    await store.put({ ...current, lastAccessedAtMs: now });
                }
            });
        }
        return { kind: "hit", value: loaded.snapshot };
    }

    async #applyAppended(
        hostId: HostId,
        sessionId: SessionId,
        transcript: InlineSessionTranscript,
        now: number,
    ): Promise<ApplyTranscriptResult> {
        if (this.#executor.status().kind === "disabled") {
            return { kind: "cursor_mismatch", reason: "missing_base" };
        }
        const loaded = await this.#loadSession(hostId, sessionId);
        if (loaded === null) {
            return { kind: "cursor_mismatch", reason: "missing_base" };
        }

        const reduced = reduceTranscript(loaded.snapshot, transcript, now);
        if (reduced.kind === "cursor_mismatch") {
            return reduced;
        }

        const previousCount = loaded.snapshot.entries.length;
        const newEntries = reduced.snapshot.entries.slice(previousCount);
        const addedBytes = estimateEntriesBytes(newEntries);
        const nextMeta: SessionMetaRecord = {
            approxBytes: loaded.meta.approxBytes + addedBytes,
            entriesVersion: reduced.snapshot.entriesVersion,
            entryCount: reduced.snapshot.entries.length,
            hostId,
            lastAccessedAtMs: now,
            lastEntryId: reduced.snapshot.cursor?.since ?? null,
            leafId: reduced.snapshot.leafId,
            sessionId,
            updatedAtMs: now,
        };

        const outcome = await this.#executor.write(["sessionMeta", "sessionEntries"], async (tx) => {
            const metaStore = tx.objectStore("sessionMeta");
            const entryStore = tx.objectStore("sessionEntries");
            await Promise.all([
                metaStore.put(nextMeta),
                ...newEntries.map((entry, offset) =>
                    entryStore.put({
                        entry,
                        hostId,
                        seq: previousCount + offset,
                        sessionId,
                    }),
                ),
            ]);
        });

        if (outcome.kind === "completed" && newEntries.length > 0) {
            await this.#executor.evictToBudget();
        }
        return reduced;
    }

    async #applyFull(
        hostId: HostId,
        sessionId: SessionId,
        transcript: InlineSessionTranscript,
        now: number,
    ): Promise<ApplyTranscriptResult> {
        const reduced = reduceTranscript(null, transcript, now);
        if (reduced.kind !== "applied") {
            return reduced;
        }

        const { snapshot } = reduced;
        const nextMeta: SessionMetaRecord = {
            approxBytes: estimateEntriesBytes(snapshot.entries),
            entriesVersion: snapshot.entriesVersion,
            entryCount: snapshot.entries.length,
            hostId,
            lastAccessedAtMs: now,
            lastEntryId: snapshot.cursor?.since ?? null,
            leafId: snapshot.leafId,
            sessionId,
            updatedAtMs: now,
        };

        const outcome = await this.#executor.write(["sessionMeta", "sessionEntries"], async (tx) => {
            const metaStore = tx.objectStore("sessionMeta");
            const entryStore = tx.objectStore("sessionEntries");
            await entryStore.delete(sessionEntriesKeyRange(hostId, sessionId));
            await Promise.all([
                metaStore.put(nextMeta),
                ...snapshot.entries.map((entry, seq) =>
                    entryStore.put({
                        entry,
                        hostId,
                        seq,
                        sessionId,
                    }),
                ),
            ]);
        });

        if (outcome.kind === "completed") {
            await this.#executor.evictToBudget();
        }
        return reduced;
    }

    async #enqueue<Result>(hostId: HostId, sessionId: SessionId, task: () => Promise<Result>): Promise<Result> {
        const key = sessionCompositeKey(hostId, sessionId);
        const previous = this.#writeQueues.get(key) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(task);
        this.#writeQueues.set(key, next);
        try {
            return await next;
        } finally {
            if (this.#writeQueues.get(key) === next) {
                this.#writeQueues.delete(key);
            }
        }
    }

    async #loadSession(hostId: HostId, sessionId: SessionId): Promise<LoadedSession | null> {
        const outcome = await this.#executor.read(["sessionMeta", "sessionEntries"], async (tx) => {
            const [rawMeta, rawEntries] = await Promise.all([
                tx.objectStore("sessionMeta").get([hostId, sessionId]),
                tx.objectStore("sessionEntries").getAll(sessionEntriesKeyRange(hostId, sessionId)),
            ]);
            return { rawEntries, rawMeta };
        });
        if (outcome.kind === "disabled") {
            return null;
        }

        const meta = parseSessionMetaRecord(outcome.value.rawMeta);
        if (meta === null) {
            return null;
        }

        const entries: CachedSessionEntry[] = [];
        for (const rawRow of outcome.value.rawEntries) {
            const parsedRow = parseSessionEntryRecord(rawRow);
            if (parsedRow === null) {
                return null;
            }
            entries.push(parsedRow.entry);
        }
        if (entries.length !== meta.entryCount) {
            return null;
        }

        return {
            meta,
            snapshot: {
                cursor: extractResumeCursor(meta.entriesVersion, entries),
                entries,
                entriesVersion: meta.entriesVersion,
                leafId: meta.leafId,
                updatedAtMs: meta.updatedAtMs,
            },
        };
    }
}
