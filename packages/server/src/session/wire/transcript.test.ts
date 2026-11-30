import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { SESSION_TRANSCRIPT_INLINE_MAX_BYTES, SessionTranscriptSchema } from "@pivia/protocol";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import type { SessionTranscriptInput } from "./transcript.ts";

import { toSessionTranscript } from "./transcript.ts";

const ENTRIES_VERSION = "3:1.7.0";

/** A label entry, used as a fixture because every field is small and self-contained. */
function entry(id: string): SessionEntry {
    return { id, label: id, parentId: null, targetId: id, timestamp: "2026-01-02T03:04:05.000Z", type: "label" };
}

const E1 = entry("e1");
const E2 = entry("e2");
const E3 = entry("e3");

/** Ids of the entries a transcript carries, or `null` when they were offloaded to HTTP. */
function idsOf(result: ReturnType<typeof transcript>): null | string[] {
    return result.entries.mode === "inline" ? result.entries.data.map((item) => item.id) : null;
}

function transcript(overrides: Partial<SessionTranscriptInput> = {}) {
    return toSessionTranscript({
        entries: [E1, E2, E3],
        entriesVersion: ENTRIES_VERSION,
        leafId: "e3",
        maxInlineBytes: SESSION_TRANSCRIPT_INLINE_MAX_BYTES,
        query: {},
        ...overrides,
    });
}

describe("toSessionTranscript", () => {
    it("answers a client without a cursor with the whole transcript", () => {
        const result = transcript();

        expect(result.mode).toBe("full");
        expect(idsOf(result)).toEqual(["e1", "e2", "e3"]);
        expect(result.leafId).toBe("e3");
    });

    it("continues after the entry id the client already holds", () => {
        const result = transcript({ query: { entriesVersion: ENTRIES_VERSION, since: "e1" } });

        expect(result.mode).toBe("appended");
        expect(idsOf(result)).toEqual(["e2", "e3"]);
    });

    it("answers an empty append when the client already holds the last entry", () => {
        const result = transcript({ query: { entriesVersion: ENTRIES_VERSION, since: "e3" } });

        expect(result.mode).toBe("appended");
        expect(idsOf(result)).toEqual([]);
    });

    it("starts over when the client holds entries of another shape version", () => {
        const result = transcript({ query: { entriesVersion: "2:1.6.0", since: "e1" } });

        expect(result.mode).toBe("full");
        expect(idsOf(result)).toEqual(["e1", "e2", "e3"]);
    });

    it("starts over for a cursor that half matches", () => {
        expect(transcript({ query: { since: "e1" } }).mode).toBe("full");
        expect(transcript({ query: { entriesVersion: ENTRIES_VERSION } }).mode).toBe("full");
    });

    it("starts over when the cursor entry is not in the log", () => {
        const result = transcript({ query: { entriesVersion: ENTRIES_VERSION, since: "missing" } });

        expect(result.mode).toBe("full");
        expect(idsOf(result)).toEqual(["e1", "e2", "e3"]);
    });

    it("carries a slice inline up to the byte limit and points at HTTP above it", () => {
        const cursor = { entriesVersion: ENTRIES_VERSION, since: "e1" };
        const serializedBytes = Buffer.byteLength(JSON.stringify([E2, E3]), "utf8");

        expect(transcript({ maxInlineBytes: serializedBytes, query: cursor }).entries.mode).toBe("inline");
        expect(transcript({ maxInlineBytes: serializedBytes - 1, query: cursor }).entries.mode).toBe("fetch");
    });

    it("reports a moved leaf without entries after a branch change", () => {
        const result = transcript({ leafId: "e2", query: { entriesVersion: ENTRIES_VERSION, since: "e3" } });

        expect(result.mode).toBe("appended");
        expect(idsOf(result)).toEqual([]);
        expect(result.leafId).toBe("e2");
    });

    it("carries a session without entries as an empty full transcript", () => {
        const result = transcript({ entries: [], leafId: null });

        expect(result.mode).toBe("full");
        expect(idsOf(result)).toEqual([]);
        expect(result.leafId).toBeNull();
    });

    it("always produces a value that satisfies the wire schema", () => {
        const results = [
            transcript(),
            transcript({ query: { entriesVersion: ENTRIES_VERSION, since: "e1" } }),
            transcript({ maxInlineBytes: 0 }),
            transcript({ entries: [], leafId: null }),
        ];

        for (const result of results) {
            expect(Value.Check(SessionTranscriptSchema, result)).toBe(true);
        }
    });
});
