import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "../http/index.ts";
import { SessionPathParamsSchema } from "./ids.ts";

/**
 * One append-only session entry, carried verbatim from the Pi SDK.
 *
 * The SDK type is the only definition of an entry, and Fastify's serializer passes an unconstrained
 * value through unchanged; only the envelope is validated.
 */
export const SessionEntrySchema = Type.Unsafe<SessionEntry>({});

/** Opaque session entry id, borrowed from the SDK entry base type. */
export const SessionEntryIdSchema = Type.String({ minLength: 1 });

export type SessionEntryId = SessionEntry["id"];

/**
 * Version of the entry shapes that a transcript carries.
 *
 * A newer SDK can migrate a session file and keep its entry ids while changing its entry shapes, so
 * a client echoes the value it cached and replaces its transcript when it changes. The schema pins
 * no format on purpose: a tab left open across an upgrade must degrade to `mode: "full"`, which an
 * equality mismatch gives and a rejected pattern would not.
 */
export const SessionEntriesVersionSchema = Type.String({ minLength: 1 });

export type SessionEntriesVersion = Static<typeof SessionEntriesVersionSchema>;

/**
 * Largest UTF-8 size of an entries slice that one socket message carries inline.
 *
 * A larger slice arrives as `mode: "fetch"`, so a long session never turns one socket message into
 * a megabyte.
 */
export const SESSION_TRANSCRIPT_INLINE_MAX_BYTES = 64 * 1024;

/**
 * Entries of one transcript slice: carried inline, or fetched over HTTP.
 *
 * Above {@link SESSION_TRANSCRIPT_INLINE_MAX_BYTES} the server sends `mode: "fetch"` and the client
 * reads the same slice from `GET /api/sessions/:id/transcript`. It holds later transcript messages
 * meanwhile, because the fetched slice already contains entries of the messages that arrived after
 * the fetch instruction.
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

/** Entries of one transcript slice. */
export type SessionEntries = Static<typeof SessionEntriesSchema>;

/**
 * Query of the transcript endpoint and of the session socket handshake.
 *
 * The resume cursor is the pair `entriesVersion` and `since`. A missing half, a different version,
 * or an unknown id yields a full transcript, so a lone field degrades the response instead of
 * failing the request.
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
 * The session is append-only, so a client resumes with the pair it already holds and the server
 * answers `mode: "appended"` with the entries that follow it, or `mode: "full"` when the cursor is
 * missing or stale. The endpoint never answers `entries.mode: "fetch"`.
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

/** HTTP endpoint for reading full or incremental transcripts when inline socket delivery is bypassed. */
export const sessionTranscriptEndpoint = defineHttpEndpoint({
    method: "GET",
    path: "/api/sessions/:id/transcript",
    public: false,
    schema: {
        params: SessionPathParamsSchema,
        querystring: SessionTranscriptQuerySchema,
        response: { 200: SessionTranscriptSchema },
    },
});
