import type {
    CatalogSnapshot,
    HostId,
    SessionEntriesVersion,
    SessionEntryId,
    SessionId,
    SessionSummary,
    SessionTranscript,
} from "@pivia/protocol";

/** Configuration options for {@link AppCache}. */
export interface AppCacheOptions {
    readonly budget?: Partial<CacheBudget> | undefined;
    readonly dbName?: string | undefined;
    readonly getPinnedSessions?: (() => readonly PinnedSessionKey[]) | undefined;
    readonly nowMs?: (() => number) | undefined;
}

/**
 * Outcome of applying an inline transcript update to the cache.
 *
 * `cursor_mismatch` signals that an `appended` update cannot be merged onto local state so the
 * caller can re-fetch a full transcript.
 */
export type ApplyTranscriptResult =
    | { readonly kind: "applied"; readonly snapshot: CachedSessionSnapshot }
    | {
          readonly kind: "cursor_mismatch";
          readonly reason: "entries_version_changed" | "missing_base";
      };

/** Soft capacity thresholds enforced by LRU session eviction. */
export interface CacheBudget {
    readonly maxSessions: number;
    readonly maxTotalBytes: number;
}

/** Cached workspace session catalog snapshot for one server host. */
export interface CachedCatalogSnapshot {
    readonly sessions: readonly SessionSummary[];
    readonly updatedAtMs: number;
}

/** Why client caching was disabled for the current page session. */
export type CacheDisableReason = "blocked" | "denied" | "error" | "quota_exceeded" | "unsupported";

/** One append-only transcript entry, derived from the `@pivia/protocol` inline slice. */
export type CachedSessionEntry = Extract<SessionTranscript["entries"], { readonly mode: "inline" }>["data"][number];

/** Complete cached transcript state for one session. */
export interface CachedSessionSnapshot {
    readonly cursor: null | SessionResumeCursor;
    readonly entries: readonly CachedSessionEntry[];
    readonly entriesVersion: SessionEntriesVersion;
    readonly leafId: null | SessionEntryId;
    readonly updatedAtMs: number;
}

/** Lifecycle and isolation controls for the client cache. */
export interface CacheLifecycle {
    clearAll(): Promise<void>;
    clearHost(hostId: HostId): Promise<void>;
    status(): CacheStatus;
}

/** Discriminated read result distinguishing cache hits from absent or corrupt records. */
export type CacheReadResult<T> = { readonly kind: "hit"; readonly value: T } | { readonly kind: "miss" };

/** Current operational status of the client cache. */
export type CacheStatus =
    { readonly kind: "active" } | { readonly kind: "disabled"; readonly reason: CacheDisableReason };

/** Narrow cache interface for workspace catalog persistence. */
export interface CatalogCache {
    read(hostId: HostId): Promise<CacheReadResult<CachedCatalogSnapshot>>;
    removeSession(hostId: HostId, sessionId: SessionId, updatedAtMs?: number): Promise<void>;
    replaceSnapshot(hostId: HostId, snapshot: CatalogSnapshot): Promise<CachedCatalogSnapshot>;
    upsertSession(hostId: HostId, session: SessionSummary, updatedAtMs?: number): Promise<void>;
}

/**
 * Transcript payload whose entries are already resolved inline.
 *
 * `mode: "fetch"` placeholders must never enter the cache; callers resolve HTTP fetches first.
 */
export type InlineSessionTranscript = {
    readonly entries: Extract<SessionTranscript["entries"], { readonly mode: "inline" }>;
} & Omit<SessionTranscript, "entries">;

/** Composite identifier for a session scoped to its server host. */
export interface PinnedSessionKey {
    readonly hostId: HostId;
    readonly sessionId: SessionId;
}

/**
 * Narrow cache interface for per-session transcript persistence and incremental reduction.
 *
 * Implementations serialize writes per `(hostId, sessionId)` so concurrent arrivals never interleave.
 */
export interface SessionCache {
    applyTranscript(
        hostId: HostId,
        sessionId: SessionId,
        transcript: InlineSessionTranscript,
    ): Promise<ApplyTranscriptResult>;
    deleteSession(hostId: HostId, sessionId: SessionId): Promise<void>;
    readCursor(hostId: HostId, sessionId: SessionId): Promise<null | SessionResumeCursor>;
    readSession(hostId: HostId, sessionId: SessionId): Promise<CacheReadResult<CachedSessionSnapshot>>;
}

/** Metadata input evaluated by the pure LRU eviction planner. */
export interface SessionEvictionCandidate {
    readonly approxBytes: number;
    readonly hostId: HostId;
    readonly lastAccessedAtMs: number;
    readonly sessionId: SessionId;
}

/**
 * Atomic resume cursor echoed to `session:attach` and `GET /api/sessions/:id/transcript`.
 *
 * Pairing `entriesVersion` and `since` prevents partial cursors from being constructed or stored.
 */
export interface SessionResumeCursor {
    readonly entriesVersion: SessionEntriesVersion;
    readonly since: SessionEntryId;
}

/**
 * Build a collision-free string key for `(hostId, sessionId)` maps and sets.
 *
 * JSON array encoding prevents delimiter characters inside `hostId` or `sessionId` from colliding.
 */
export function sessionCompositeKey(hostId: HostId, sessionId: SessionId): string {
    return JSON.stringify([hostId, sessionId]);
}
