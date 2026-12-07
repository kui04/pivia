import {
    HostIdSchema,
    SessionEntriesVersionSchema,
    SessionEntryIdSchema,
    SessionIdSchema,
    SessionSummarySchema,
} from "@pivia/protocol";
import { Type } from "typebox";
import { Value } from "typebox/value";

import type { CatalogRecord, SessionEntryRecord, SessionMetaRecord } from "../storage/schema";
import type { CachedSessionEntry } from "../types";

const FALLBACK_ENTRY_BYTES = 256;
const textEncoder = new TextEncoder();

// Every timestamp and size below is a `Type.Number()`, which already rejects `NaN` and both
// infinities, so the parse functions add no finiteness check of their own.
const CatalogRecordSchema = Type.Object(
    {
        hostId: HostIdSchema,
        sessions: Type.Array(SessionSummarySchema),
        updatedAtMs: Type.Number(),
    },
    { additionalProperties: false },
);

const sessionMetaBaseFields = {
    approxBytes: Type.Number({ minimum: 0 }),
    entriesVersion: SessionEntriesVersionSchema,
    hostId: HostIdSchema,
    lastAccessedAtMs: Type.Number(),
    leafId: Type.Union([SessionEntryIdSchema, Type.Null()]),
    sessionId: SessionIdSchema,
    updatedAtMs: Type.Number(),
};

const SessionMetaRecordSchema = Type.Union([
    Type.Object(
        {
            ...sessionMetaBaseFields,
            entryCount: Type.Literal(0),
            lastEntryId: Type.Null(),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            ...sessionMetaBaseFields,
            entryCount: Type.Integer({ minimum: 1 }),
            lastEntryId: SessionEntryIdSchema,
        },
        { additionalProperties: false },
    ),
]);

/**
 * One stored session entry.
 *
 * `@pivia/protocol` leaves `SessionEntrySchema` unconstrained because the Pi SDK owns the entry shape,
 * so `Type.Unsafe<CachedSessionEntry>` carries that type and only the fields the cache indexes by are
 * checked at the trust boundary.
 */
const StoredSessionEntrySchema = Type.Intersect([
    Type.Object({
        id: SessionEntryIdSchema,
        type: Type.String({ minLength: 1 }),
    }),
    Type.Unsafe<CachedSessionEntry>({}),
]);

const SessionEntryRecordSchema = Type.Object(
    {
        entry: StoredSessionEntrySchema,
        hostId: HostIdSchema,
        seq: Type.Integer({ minimum: 0 }),
        sessionId: SessionIdSchema,
    },
    { additionalProperties: false },
);

/** Estimate the total storage footprint in bytes of an entry list. */
export function estimateEntriesBytes(entries: readonly CachedSessionEntry[]): number {
    let total = 0;
    for (const entry of entries) {
        total += estimateEntryBytes(entry);
    }
    return total;
}

/** Estimate the UTF-8 storage footprint in bytes of one session entry. */
export function estimateEntryBytes(entry: CachedSessionEntry): number {
    try {
        const serialized = JSON.stringify(entry);
        return typeof serialized === "string" ? textEncoder.encode(serialized).byteLength : FALLBACK_ENTRY_BYTES;
    } catch {
        return FALLBACK_ENTRY_BYTES;
    }
}

/** Parse an untrusted `catalogs` record from storage; returns `null` when corrupt or malformed. */
export function parseCatalogRecord(raw: unknown): CatalogRecord | null {
    return Value.Check(CatalogRecordSchema, raw) ? raw : null;
}

/** Parse an untrusted `sessionEntries` record from storage; returns `null` when corrupt or malformed. */
export function parseSessionEntryRecord(raw: unknown): null | SessionEntryRecord {
    if (!Value.Check(SessionEntryRecordSchema, raw)) {
        return null;
    }
    return {
        entry: raw.entry,
        hostId: raw.hostId,
        seq: raw.seq,
        sessionId: raw.sessionId,
    };
}

/** Parse an untrusted `sessionMeta` record from storage; returns `null` when corrupt or malformed. */
export function parseSessionMetaRecord(raw: unknown): null | SessionMetaRecord {
    return Value.Check(SessionMetaRecordSchema, raw) ? raw : null;
}
