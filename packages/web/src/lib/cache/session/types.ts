import type { FileEntry } from "@earendil-works/pi-coding-agent";
import type { EntriesVersion, SessionId, SessionPrefixAnchor } from "@pivia/protocol";

import type { CacheFallbackReason } from "../shared";

/** Cached transcript of one session. */
export interface CachedSessionSnapshot {
    readonly entries: readonly FileEntry[];
    readonly meta: SessionCacheMeta;
}

/**
 * Persistence for one session transcript.
 *
 * Unmigrated v1/v2 sessions have `entriesVersion: null` and entry ids that change on every read;
 * callers must not pass them to this cache.
 */
export interface SessionCache {
    /**
     * Appends entries that continue the exact cached prefix named by `anchor`.
     *
     * Returns `skipped-stale` when there is no cached session, when the memory fallback has no
     * prefix, when the cached prefix no longer matches, or when `entries` is empty.
     */
    appendEntries(
        sessionId: SessionId,
        anchor: SessionPrefixAnchor,
        entries: readonly FileEntry[],
    ): Promise<SessionCacheWriteOutcome>;
    delete(sessionId: SessionId): Promise<void>;
    get(sessionId: SessionId): Promise<CachedSessionSnapshot | null>;
    /**
     * Replaces the transcript.
     *
     * Requires at least the session header at index 0, with `entries[0].id === sessionId`; an
     * empty array is invalid and the caller must use `delete` instead.
     *
     * A slower tab can only offer an older, shorter snapshot of the same history. When the stored
     * record has the same `entriesVersion` and an equal or longer entry count, and the last id of
     * `entries` already sits at that index, the write is skipped as stale. A divergent rewrite
     * (a different last id at that index) is accepted.
     */
    replaceEntries(
        sessionId: SessionId,
        entriesVersion: EntriesVersion,
        entries: readonly FileEntry[],
    ): Promise<SessionCacheWriteOutcome>;
}

/** Eviction budget for the session entries cache. */
export interface SessionCacheBudgetOptions {
    /** Total cache byte budget across all sessions; defaults to 100 MB. */
    readonly maxBytes?: number | undefined;
    /** Maximum number of cached sessions; defaults to 80. */
    readonly maxSessions?: number | undefined;
    /** Sessions that eviction must keep, such as focused or streaming panes. Defaults to none. */
    readonly protectedSessionIds?: (() => readonly SessionId[]) | undefined;
}

/** Metadata stored per cached session in `session_meta`. */
export interface SessionCacheMeta {
    readonly entriesVersion: EntriesVersion;
    /** Total cached entry count including the session header at index 0; always >= 1. */
    readonly entryCount: number;
    readonly estimatedBytes: number;
    readonly lastAccessedAtMs: number;
    /** Id of the last cached entry; equals `sessionId` when only the header is cached. */
    readonly lastEntryId: string;
    readonly sessionId: SessionId;
}

/**
 * Explicit outcome of one session cache write.
 *
 * `skipped-stale` is advisory: the next snapshot or replay repairs the record, and callers must
 * not rebuild a sync cursor from the cache.
 */
export type SessionCacheWriteOutcome =
    | { readonly kind: "memory-fallback"; readonly reason: CacheFallbackReason }
    | { readonly kind: "skipped-stale" }
    | { readonly kind: "written" };

/** One persisted session entry row, keyed by `[sessionId, index]`. */
export interface SessionEntryRow {
    readonly entry: FileEntry;
    readonly index: number;
    readonly sessionId: SessionId;
}
