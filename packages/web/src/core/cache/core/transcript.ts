import type { SessionEntriesVersion } from "@pivia/protocol";

import type {
    ApplyTranscriptResult,
    CachedSessionEntry,
    CachedSessionSnapshot,
    InlineSessionTranscript,
    SessionResumeCursor,
} from "../types";

/**
 * Derive an atomic resume cursor from a cached transcript's version and entries.
 *
 * Returns `null` when `entries` is empty because `since` must identify a concrete entry id.
 */
export function extractResumeCursor(
    entriesVersion: SessionEntriesVersion,
    entries: readonly CachedSessionEntry[],
): null | SessionResumeCursor {
    const lastEntry = entries.at(-1);
    if (lastEntry === undefined) {
        return null;
    }
    return { entriesVersion, since: lastEntry.id };
}

/**
 * Purely reduce an incoming inline transcript onto an existing cached snapshot.
 *
 * `mode: "full"` replaces the snapshot unconditionally; `mode: "appended"` requires a matching base
 * snapshot with the same `entriesVersion` and deduplicates overlapping entry ids.
 */
export function reduceTranscript(
    current: CachedSessionSnapshot | null,
    incoming: InlineSessionTranscript,
    updatedAtMs: number,
): ApplyTranscriptResult {
    if (incoming.mode === "full") {
        const entries = [...incoming.entries.data];
        return {
            kind: "applied",
            snapshot: {
                cursor: extractResumeCursor(incoming.entriesVersion, entries),
                entries,
                entriesVersion: incoming.entriesVersion,
                leafId: incoming.leafId,
                updatedAtMs,
            },
        };
    }

    if (current === null) {
        return { kind: "cursor_mismatch", reason: "missing_base" };
    }
    if (current.entriesVersion !== incoming.entriesVersion) {
        return { kind: "cursor_mismatch", reason: "entries_version_changed" };
    }

    const seenIds = new Set(current.entries.map((entry) => entry.id));
    const appended: CachedSessionEntry[] = [];
    for (const entry of incoming.entries.data) {
        if (!seenIds.has(entry.id)) {
            seenIds.add(entry.id);
            appended.push(entry);
        }
    }

    const entries = appended.length === 0 ? current.entries : [...current.entries, ...appended];
    return {
        kind: "applied",
        snapshot: {
            cursor: extractResumeCursor(current.entriesVersion, entries),
            entries,
            entriesVersion: current.entriesVersion,
            leafId: incoming.leafId,
            updatedAtMs,
        },
    };
}
