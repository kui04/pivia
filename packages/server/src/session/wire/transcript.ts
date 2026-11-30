import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type {
    SessionEntries,
    SessionEntriesVersion,
    SessionEntryId,
    SessionTranscript,
    SessionTranscriptQuery,
} from "@pivia/protocol";

/** Everything {@link toSessionTranscript} reads to build one transcript. */
export interface SessionTranscriptInput {
    /** Every entry of the session in append order, without the session file header. */
    readonly entries: readonly SessionEntry[];
    /** Entry shapes version of the entries this server produces. */
    readonly entriesVersion: SessionEntriesVersion;
    /** Current branch tip, or `null` for a session without entries. */
    readonly leafId: null | SessionEntryId;
    /**
     * Largest serialized entry slice to carry inline. The transport that carries the transcript
     * decides it: a socket message has a frame budget, an HTTP body does not.
     */
    readonly maxInlineBytes: number;
    /** Resume cursor of the requesting client. */
    readonly query: SessionTranscriptQuery;
}

/**
 * Carry an entry slice inline while it fits one socket message, and point at HTTP otherwise.
 *
 * A live transcript message uses this directly: it already knows the appended slice and must not
 * make the builder re-slice the whole log per append.
 */
export function toSessionEntries(entries: readonly SessionEntry[], maxInlineBytes: number): SessionEntries {
    const data = [...entries];
    const fitsInline = Buffer.byteLength(JSON.stringify(data), "utf8") <= maxInlineBytes;
    return fitsInline ? { data, mode: "inline" } : { mode: "fetch" };
}

/**
 * Build the transcript one client asked for.
 *
 * A client resumes with the pair it already holds: the entry shapes version and the last entry id.
 * The server answers `mode: "appended"` with the entries that follow that id while the version
 * matches, and `mode: "full"` when either half is missing or stale. An appended slice can be empty:
 * branch navigation moves `leafId` without appending an entry.
 *
 * The session log is append-only across branches, so an id that is still in the log always
 * describes a position in it, whichever branch the client was reading.
 *
 * A slice whose serialized size exceeds `maxInlineBytes` arrives as `entries: { mode: "fetch" }`;
 * the client then reads it from the transcript endpoint with the same cursor.
 */
export function toSessionTranscript(input: SessionTranscriptInput): SessionTranscript {
    const { entries, entriesVersion, leafId, query } = input;

    let resumed: null | SessionEntry[] = null;
    if (query.since !== undefined && query.entriesVersion === entriesVersion) {
        const cursorIndex = entries.findIndex((entry) => entry.id === query.since);
        if (cursorIndex !== -1) {
            resumed = entries.slice(cursorIndex + 1);
        }
    }

    return {
        entries: toSessionEntries(resumed ?? entries, input.maxInlineBytes),
        entriesVersion,
        leafId,
        mode: resumed === null ? "full" : "appended",
    };
}
