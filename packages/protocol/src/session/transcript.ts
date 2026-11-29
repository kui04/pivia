import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

/**
 * One append-only session entry, carried verbatim from the Pi SDK.
 *
 * The schema is intentionally unconstrained: the SDK type is the single definition of the entry
 * shape, and Fastify's serializer passes an unconstrained value through unchanged. Only the
 * enclosing envelope is validated.
 */
export const SessionEntrySchema = Type.Unsafe<SessionEntry>({});

/** Opaque session entry id, borrowed from the SDK entry base type. */
export const SessionEntryIdSchema = Type.String({ minLength: 1 });

/** Opaque session entry id, borrowed from the SDK entry base type. */
export type SessionEntryId = SessionEntry["id"];

/**
 * Version of the entry shapes that a transcript carries.
 *
 * The server derives it from the session file format version and the Pi SDK version that produced
 * the entries. A session file migrated by a newer SDK keeps its entry ids but changes its entry
 * shapes, so the id alone cannot tell a client whether its cached entries still match the server.
 * Clients treat the value as opaque, echo the last one they received, and replace their transcript
 * when it changes.
 *
 * The schema deliberately pins no format: a tab left open across a server upgrade must degrade to
 * `mode: "full"`, which an equality mismatch gives and a rejected pattern would not.
 */
export const SessionEntriesVersionSchema = Type.String({ minLength: 1 });

/** Version of the entry shapes that a transcript carries. */
export type SessionEntriesVersion = Static<typeof SessionEntriesVersionSchema>;

/**
 * Largest UTF-8 size of a transcript entries slice that one socket message may carry inline.
 *
 * A server measures the serialized slice once and sends `mode: "fetch"` above this limit, so a long
 * session never turns one socket message into a megabyte.
 */
export const SESSION_TRANSCRIPT_INLINE_MAX_BYTES = 64 * 1024;

/**
 * Entries of one transcript slice: carried inline, or fetched over HTTP.
 *
 * A server that would exceed {@link SESSION_TRANSCRIPT_INLINE_MAX_BYTES} sends `mode: "fetch"`. The
 * client then reads the same slice from `GET /api/sessions/:id/transcript` with the cursor it
 * already holds, and the response carries the authoritative `mode` and `leafId`.
 *
 * A client holds later transcript messages while a fetch is in flight: the fetched slice can
 * already contain entries of the messages that arrived after the fetch instruction.
 */
export const SessionEntriesSchema = Type.Union([
    Type.Object(
        {
            data: Type.Array(SessionEntrySchema),
            mode: Type.Literal("inline"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            mode: Type.Literal("fetch"),
        },
        { additionalProperties: false },
    ),
]);

/** Entries of one transcript slice: carried inline, or fetched over HTTP. */
export type SessionEntries = Static<typeof SessionEntriesSchema>;

/**
 * Query of the transcript endpoint and of the session socket handshake.
 *
 * A resume cursor is the pair `entriesVersion` and `since`: the entry shapes version the client's
 * cached entries were produced under and the last entry id it holds. The server answers a full
 * transcript when either half is missing, when the version differs, or when the id is unknown, so
 * a lone field degrades the response instead of failing the request.
 */
export const SessionTranscriptQuerySchema = Type.Object(
    {
        /** Echo of the `entriesVersion` that carried the client's cached entries. */
        entriesVersion: Type.Optional(SessionEntriesVersionSchema),
        /** Resume after this entry id; an unknown id yields a full transcript. */
        since: Type.Optional(SessionEntryIdSchema),
    },
    { additionalProperties: false },
);

/** Query of the transcript endpoint and of the session socket handshake. */
export type SessionTranscriptQuery = Static<typeof SessionTranscriptQuerySchema>;

/**
 * Transcript carried by the session snapshot, by every live transcript message, and by the
 * transcript endpoint.
 *
 * The session is append-only, so a client resumes with the pair it already holds: the entry shapes
 * version and the last entry id, both sent on the handshake or the query. The server answers
 * `mode: "appended"` with the entries that follow that id while the version matches, and
 * `mode: "full"` when either half of the cursor is missing or stale.
 *
 * The transcript endpoint never answers `entries.mode: "fetch"`; a fetch from a socket continues
 * over HTTP and ends there.
 */
export const SessionTranscriptSchema = Type.Object(
    {
        entries: SessionEntriesSchema,
        /** Entry shapes version shared by every entry of this transcript. */
        entriesVersion: SessionEntriesVersionSchema,
        /** Current branch tip, or `null` for a session with no entries. */
        leafId: Type.Union([SessionEntryIdSchema, Type.Null()]),
        mode: Type.Union([Type.Literal("appended"), Type.Literal("full")]),
    },
    { additionalProperties: false },
);

/** Transcript carried by the session snapshot, every live transcript message, and the endpoint. */
export type SessionTranscript = Static<typeof SessionTranscriptSchema>;
