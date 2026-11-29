import { Value } from "typebox/value";
import { describe, expect, expectTypeOf, it } from "vitest";

import type { SessionEntriesVersion, SessionTranscript } from "./transcript.ts";

import { SessionTranscriptSchema } from "./transcript.ts";

const APPENDED = {
    entries: { data: [], mode: "inline" },
    entriesVersion: "3:1.7.0",
    leafId: null,
    mode: "appended",
};

describe("session transcript protocol", () => {
    it("requires the entry shapes version on every transcript", () => {
        expect(Value.Check(SessionTranscriptSchema, APPENDED)).toBe(true);
        expect(
            Value.Check(SessionTranscriptSchema, { entries: { data: [], mode: "inline" }, leafId: null, mode: "full" }),
        ).toBe(false);
        expect(Value.Check(SessionTranscriptSchema, { ...APPENDED, entriesVersion: "" })).toBe(false);
    });

    it("keeps the resume mode a closed union", () => {
        expect(Value.Check(SessionTranscriptSchema, { ...APPENDED, mode: "full" })).toBe(true);
        expect(Value.Check(SessionTranscriptSchema, { ...APPENDED, mode: "partial" })).toBe(false);
    });

    it("carries entries inline or as a fetch instruction, never both", () => {
        expect(Value.Check(SessionTranscriptSchema, { ...APPENDED, entries: { mode: "fetch" } })).toBe(true);
        expect(Value.Check(SessionTranscriptSchema, { ...APPENDED, entries: { data: [], mode: "fetch" } })).toBe(false);
        expect(Value.Check(SessionTranscriptSchema, { ...APPENDED, entries: { mode: "offload" } })).toBe(false);
    });

    it("carries the version as an opaque protocol-owned string", () => {
        expectTypeOf<SessionEntriesVersion>().toEqualTypeOf<string>();
        expectTypeOf<SessionTranscript["entriesVersion"]>().toEqualTypeOf<SessionEntriesVersion>();
    });
});
