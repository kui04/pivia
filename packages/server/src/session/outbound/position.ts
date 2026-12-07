import type {
    SessionEntriesVersion,
    SessionEntryId,
    SessionStreamMessage,
    SessionTranscript,
    SessionTranscriptQuery,
} from "@pivia/protocol";

/**
 * Position in the session log that one client has been handed.
 *
 * `unknown` covers every state where this server cannot prove what the client holds: a handshake
 * without a complete cursor, a slice the client fetched over HTTP, and a session an extension
 * replaced. It cannot be read from the runtime, because a dropped entry is in the log but not in
 * the client.
 */
export type SessionPosition =
    | { readonly entriesVersion: SessionEntriesVersion; readonly kind: "known"; readonly since: SessionEntryId }
    | { readonly kind: "unknown" };

/** Position that proves nothing; the next replacement snapshot carries a full transcript. */
export const UNKNOWN_SESSION_POSITION: SessionPosition = { kind: "unknown" };

/** Read the handshake query as a position; a half cursor means `unknown`, not an error. */
export function parseSessionPosition(query: SessionTranscriptQuery): SessionPosition {
    if (query.entriesVersion === undefined || query.since === undefined) {
        return UNKNOWN_SESSION_POSITION;
    }
    return { entriesVersion: query.entriesVersion, kind: "known", since: query.since };
}

/** Position after one message was handed to the socket. */
export function positionAfter(position: SessionPosition, message: SessionStreamMessage): SessionPosition {
    switch (message.type) {
        case "session:replaced":
            // The next snapshot describes a different log, so nothing carries over.
            return UNKNOWN_SESSION_POSITION;
        case "session:snapshot":
            return positionOfTranscript(position, message.snapshot.transcript);
        case "session:transcript":
            return positionOfTranscript(position, message.transcript);
        default:
            return position;
    }
}

/** Query that asks the transcript builder for the entries this client is missing. */
export function sessionPositionQuery(position: SessionPosition): SessionTranscriptQuery {
    return position.kind === "unknown" ? {} : { entriesVersion: position.entriesVersion, since: position.since };
}

/** Position after a client applied one transcript, given what it held before. */
function positionOfTranscript(previous: SessionPosition, transcript: SessionTranscript): SessionPosition {
    if (transcript.entries.mode === "fetch") {
        // The client reads this slice over HTTP, and this server never learns whether it arrived.
        return UNKNOWN_SESSION_POSITION;
    }
    const last = transcript.entries.data.at(-1);
    if (last === undefined) {
        // An appended slice with no entries moved no client; a full one left the client empty.
        return transcript.mode === "full" ? UNKNOWN_SESSION_POSITION : previous;
    }
    return { entriesVersion: transcript.entriesVersion, kind: "known", since: last.id };
}
