import type { CatalogSnapshot, HostId, SessionId, SessionSummary } from "@pivia/protocol";

import type { CacheExecutor } from "../storage/executor";
import type { CatalogRecord } from "../storage/schema";
import type { CachedCatalogSnapshot, CacheReadResult, CatalogCache } from "../types";

import { parseCatalogRecord } from "../core/codec";

/** Host-scoped {@link CatalogCache} repository backed by {@link CacheExecutor}. */
export class CatalogRepository implements CatalogCache {
    readonly #executor: CacheExecutor;
    readonly #nowMs: () => number;

    constructor(executor: CacheExecutor, nowMs: () => number) {
        this.#executor = executor;
        this.#nowMs = nowMs;
    }

    /** Reads the cached session catalog for `hostId`, returning `miss` when absent, corrupt, or disabled. */
    async read(hostId: HostId): Promise<CacheReadResult<CachedCatalogSnapshot>> {
        const outcome = await this.#executor.read(["catalogs"], async (tx) => tx.objectStore("catalogs").get(hostId));
        if (outcome.kind === "disabled") {
            return { kind: "miss" };
        }
        const parsed = parseCatalogRecord(outcome.value);
        if (parsed === null) {
            return { kind: "miss" };
        }
        return {
            kind: "hit",
            value: {
                sessions: parsed.sessions,
                updatedAtMs: parsed.updatedAtMs,
            },
        };
    }

    /** Removes one session row from the cached catalog for `hostId` if present. */
    async removeSession(hostId: HostId, sessionId: SessionId, updatedAtMs = this.#nowMs()): Promise<void> {
        await this.#executor.write(["catalogs"], async (tx) => {
            const store = tx.objectStore("catalogs");
            const existing = parseCatalogRecord(await store.get(hostId));
            if (existing === null) {
                return;
            }
            const nextSessions = existing.sessions.filter((entry) => entry.id !== sessionId);
            if (nextSessions.length === existing.sessions.length) {
                return;
            }
            const nextRecord: CatalogRecord = {
                hostId,
                sessions: nextSessions,
                updatedAtMs,
            };
            await store.put(nextRecord);
        });
    }

    /** Replaces the entire cached catalog snapshot for `hostId`. */
    async replaceSnapshot(hostId: HostId, snapshot: CatalogSnapshot): Promise<CachedCatalogSnapshot> {
        const record: CatalogRecord = {
            hostId,
            sessions: [...snapshot.sessions],
            updatedAtMs: snapshot.updatedAtMs,
        };
        await this.#executor.write(["catalogs"], async (tx) => {
            await tx.objectStore("catalogs").put(record);
        });
        return {
            sessions: record.sessions,
            updatedAtMs: record.updatedAtMs,
        };
    }

    /** Inserts or replaces one session summary row inside the cached catalog for `hostId`. */
    async upsertSession(hostId: HostId, session: SessionSummary, updatedAtMs = this.#nowMs()): Promise<void> {
        await this.#executor.write(["catalogs"], async (tx) => {
            const store = tx.objectStore("catalogs");
            const existing = parseCatalogRecord(await store.get(hostId));
            const baseSessions = existing?.sessions ?? [];
            const index = baseSessions.findIndex((entry) => entry.id === session.id);
            const nextSessions =
                index === -1
                    ? [...baseSessions, session]
                    : baseSessions.map((entry, idx) => (idx === index ? session : entry));
            const nextRecord: CatalogRecord = {
                hostId,
                sessions: nextSessions,
                updatedAtMs,
            };
            await store.put(nextRecord);
        });
    }
}
