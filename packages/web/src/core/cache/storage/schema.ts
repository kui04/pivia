import type { HostId, SessionEntriesVersion, SessionEntryId, SessionId, SessionSummary } from "@pivia/protocol";
import type { DBSchema, IDBPDatabase } from "idb";

import type { CachedSessionEntry } from "../types";

/** Default IndexedDB database name for the client cache. */
export const DEFAULT_APP_CACHE_DB_NAME = "pivia-cache";

/** Schema version for {@link AppCacheDbSchema}. */
export const APP_CACHE_DB_VERSION = 1;

/** IndexedDB schema for host-isolated catalogs and split session metadata/entries. */
export interface AppCacheDbSchema extends DBSchema {
    catalogs: {
        key: HostId;
        value: CatalogRecord;
    };
    sessionEntries: {
        indexes: {
            byHost: HostId;
        };
        key: [HostId, SessionId, number];
        value: SessionEntryRecord;
    };
    sessionMeta: {
        indexes: {
            byHost: HostId;
            byLastAccessed: number;
        };
        key: [HostId, SessionId];
        value: SessionMetaRecord;
    };
}

/** Persisted catalog record keyed by `hostId`. */
export interface CatalogRecord {
    readonly hostId: HostId;
    readonly sessions: readonly SessionSummary[];
    readonly updatedAtMs: number;
}

/** Persisted append-only session entry row keyed by `[hostId, sessionId, seq]`. */
export interface SessionEntryRecord {
    readonly entry: CachedSessionEntry;
    readonly hostId: HostId;
    readonly seq: number;
    readonly sessionId: SessionId;
}

/** Persisted per-session metadata and resume cursor, stored separately from entries for O(1) cursor reads. */
export interface SessionMetaRecord {
    readonly approxBytes: number;
    readonly entriesVersion: SessionEntriesVersion;
    readonly entryCount: number;
    readonly hostId: HostId;
    readonly lastAccessedAtMs: number;
    readonly lastEntryId: null | SessionEntryId;
    readonly leafId: null | SessionEntryId;
    readonly sessionId: SessionId;
    readonly updatedAtMs: number;
}

/** Build the inclusive key range covering every entry row belonging to `(hostId, sessionId)`. */
export function sessionEntriesKeyRange(hostId: HostId, sessionId: SessionId): IDBKeyRange {
    return IDBKeyRange.bound([hostId, sessionId, 0], [hostId, sessionId, Number.MAX_SAFE_INTEGER]);
}

/** Apply IndexedDB object store and index upgrades for {@link AppCacheDbSchema}. */
export function upgradeAppCacheDb(database: IDBPDatabase<AppCacheDbSchema>): void {
    if (!database.objectStoreNames.contains("catalogs")) {
        database.createObjectStore("catalogs", { keyPath: "hostId" });
    }
    if (!database.objectStoreNames.contains("sessionMeta")) {
        const metaStore = database.createObjectStore("sessionMeta", { keyPath: ["hostId", "sessionId"] });
        metaStore.createIndex("byHost", "hostId");
        metaStore.createIndex("byLastAccessed", "lastAccessedAtMs");
    }
    if (!database.objectStoreNames.contains("sessionEntries")) {
        const entryStore = database.createObjectStore("sessionEntries", { keyPath: ["hostId", "sessionId", "seq"] });
        entryStore.createIndex("byHost", "hostId");
    }
}
