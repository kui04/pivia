import { describe, expect, it } from "vitest";

import type { CachedSessionEntry } from "../types";

import {
    estimateEntriesBytes,
    estimateEntryBytes,
    parseCatalogRecord,
    parseSessionEntryRecord,
    parseSessionMetaRecord,
} from "./codec";

function makeEntry(content: string): CachedSessionEntry {
    return {
        id: "e1",
        message: {
            content,
            role: "user",
            timestamp: 1000,
        },
        parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message",
    };
}

describe("parseCatalogRecord", () => {
    it("accepts a valid catalog record", () => {
        const raw = {
            hostId: "host-1",
            sessions: [
                {
                    attachedClients: 1,
                    createdAtMs: 1234,
                    cwd: "/repo",
                    firstMessage: "hi",
                    id: "s1",
                    name: null,
                    runtimeState: "idle",
                },
            ],
            updatedAtMs: 5000,
        };

        expect(parseCatalogRecord(raw)).toEqual(raw);
    });

    it("rejects malformed catalog records and invalid session summaries", () => {
        expect(parseCatalogRecord(null)).toBeNull();
        expect(parseCatalogRecord({ hostId: "", sessions: [], updatedAtMs: 1 })).toBeNull();
        expect(parseCatalogRecord({ hostId: "h1", sessions: "nope", updatedAtMs: 1 })).toBeNull();
        expect(
            parseCatalogRecord({
                hostId: "h1",
                sessions: [
                    {
                        attachedClients: -1,
                        createdAtMs: 1,
                        cwd: "/repo",
                        firstMessage: "hi",
                        id: "s1",
                        name: null,
                        runtimeState: "idle",
                    },
                ],
                updatedAtMs: 1,
            }),
        ).toBeNull();
        expect(
            parseCatalogRecord({
                hostId: "h1",
                sessions: [
                    {
                        attachedClients: 0,
                        createdAtMs: 1,
                        cwd: "/repo",
                        firstMessage: "hi",
                        id: "s1",
                        name: null,
                        runtimeState: "unknown",
                    },
                ],
                updatedAtMs: 1,
            }),
        ).toBeNull();
    });
    it("rejects a record whose timestamps are not finite numbers", () => {
        const session = {
            attachedClients: 0,
            createdAtMs: 1,
            cwd: "/repo",
            firstMessage: "hi",
            id: "s1",
            name: null,
            runtimeState: "idle",
        };

        for (const unusable of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            expect(parseCatalogRecord({ hostId: "h1", sessions: [session], updatedAtMs: unusable })).toBeNull();
            expect(
                parseCatalogRecord({
                    hostId: "h1",
                    sessions: [{ ...session, createdAtMs: unusable }],
                    updatedAtMs: 1,
                }),
            ).toBeNull();
        }
    });
});

describe("parseSessionMetaRecord", () => {
    it("accepts valid empty and non-empty session metadata", () => {
        const emptyMeta = {
            approxBytes: 0,
            entriesVersion: "v1",
            entryCount: 0,
            hostId: "h1",
            lastAccessedAtMs: 100,
            lastEntryId: null,
            leafId: null,
            sessionId: "s1",
            updatedAtMs: 100,
        };
        const nonEmptyMeta = {
            ...emptyMeta,
            approxBytes: 120,
            entryCount: 2,
            lastEntryId: "e2",
            leafId: "e2",
        };

        expect(parseSessionMetaRecord(emptyMeta)).toEqual(emptyMeta);
        expect(parseSessionMetaRecord(nonEmptyMeta)).toEqual(nonEmptyMeta);
    });

    it("rejects non-finite sizes and timestamps", () => {
        const meta = {
            approxBytes: 0,
            entriesVersion: "v1",
            entryCount: 0,
            hostId: "h1",
            lastAccessedAtMs: 100,
            lastEntryId: null,
            leafId: null,
            sessionId: "s1",
            updatedAtMs: 100,
        };

        for (const unusable of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            expect(parseSessionMetaRecord({ ...meta, approxBytes: unusable })).toBeNull();
            expect(parseSessionMetaRecord({ ...meta, lastAccessedAtMs: unusable })).toBeNull();
            expect(parseSessionMetaRecord({ ...meta, updatedAtMs: unusable })).toBeNull();
        }
        expect(parseSessionMetaRecord({ ...meta, approxBytes: -1 })).toBeNull();
    });

    it("rejects inconsistent entryCount and lastEntryId invariants", () => {
        expect(
            parseSessionMetaRecord({
                approxBytes: 0,
                entriesVersion: "v1",
                entryCount: 0,
                hostId: "h1",
                lastAccessedAtMs: 100,
                lastEntryId: "e1",
                leafId: null,
                sessionId: "s1",
                updatedAtMs: 100,
            }),
        ).toBeNull();
        expect(
            parseSessionMetaRecord({
                approxBytes: 10,
                entriesVersion: "v1",
                entryCount: 1,
                hostId: "h1",
                lastAccessedAtMs: 100,
                lastEntryId: null,
                leafId: null,
                sessionId: "s1",
                updatedAtMs: 100,
            }),
        ).toBeNull();
    });
});

describe("parseSessionEntryRecord", () => {
    it("accepts a valid entry row and rejects invalid seq or entry fields", () => {
        const valid = {
            entry: makeEntry("hello"),
            hostId: "h1",
            seq: 0,
            sessionId: "s1",
        };
        expect(parseSessionEntryRecord(valid)).toEqual(valid);
        expect(parseSessionEntryRecord({ ...valid, seq: -1 })).toBeNull();
        expect(parseSessionEntryRecord({ ...valid, seq: 1.5 })).toBeNull();
        expect(parseSessionEntryRecord({ ...valid, sessionId: "../bad" })).toBeNull();
        expect(parseSessionEntryRecord({ ...valid, extra: true })).toBeNull();
        expect(parseSessionEntryRecord({ ...valid, entry: { id: "", type: "message" } })).toBeNull();
    });

    it("accepts any non-empty entry type, because the cache does not enumerate them", () => {
        const entry = { ...makeEntry("hello"), type: "compaction" };

        expect(parseSessionEntryRecord({ entry, hostId: "h1", seq: 0, sessionId: "s1" })).toEqual({
            entry,
            hostId: "h1",
            seq: 0,
            sessionId: "s1",
        });
    });
});

describe("estimateEntryBytes and estimateEntriesBytes", () => {
    it("counts UTF-8 byte length accurately for ASCII and multi-byte text", () => {
        const ascii = makeEntry("abcd");
        const cjk = makeEntry("中文测试");

        expect(estimateEntryBytes(ascii)).toBe(new TextEncoder().encode(JSON.stringify(ascii)).byteLength);
        expect(estimateEntryBytes(cjk)).toBeGreaterThan(estimateEntryBytes(ascii));
        expect(estimateEntriesBytes([ascii, cjk])).toBe(estimateEntryBytes(ascii) + estimateEntryBytes(cjk));
    });
});
