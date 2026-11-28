import { describe, expect, it } from "vitest";

import { makeSessionHeader, makeUserEntry } from "@/test/fixtures";
import { ev, sid } from "@/test/ids";

import { parseSessionCacheMeta, parseSessionEntryRow, parseSessionEntryRows } from "./schema";

describe("session schema parsers", () => {
    const meta = {
        entriesVersion: ev("3:1.5.2"),
        entryCount: 2,
        estimatedBytes: 100,
        lastAccessedAtMs: 1_000,
        lastEntryId: "e1",
        sessionId: sid("s1"),
    };

    it("accepts a valid session meta and rejects broken invariants", () => {
        expect(parseSessionCacheMeta(meta)).toEqual(meta);
        expect(parseSessionCacheMeta({ ...meta, entryCount: 0 })).toBeNull();
        expect(parseSessionCacheMeta({ ...meta, lastEntryId: "" })).toBeNull();
        expect(parseSessionCacheMeta({ ...meta, entriesVersion: "bad" })).toBeNull();
        expect(parseSessionCacheMeta({ ...meta, estimatedBytes: -1 })).toBeNull();
    });

    it("validates session entry rows and contiguous ranges", () => {
        const header = makeSessionHeader({ id: "s1" });
        const entry = makeUserEntry("e1", null, "hello");

        expect(parseSessionEntryRow({ entry: header, index: 0, sessionId: "s1" }, sid("s1"))).toEqual({
            entry: header,
            index: 0,
            sessionId: sid("s1"),
        });
        expect(parseSessionEntryRow({ entry: header, index: 0, sessionId: "s2" }, sid("s1"))).toBeNull();
        expect(parseSessionEntryRow({ entry: { type: "message" }, index: 0, sessionId: "s1" }, sid("s1"))).toBeNull();
        expect(
            parseSessionEntryRows(
                [
                    { entry: header, index: 0, sessionId: "s1" },
                    { entry, index: 2, sessionId: "s1" },
                ],
                sid("s1"),
            ),
        ).toBeNull();
        expect(
            parseSessionEntryRows(
                [
                    { entry: header, index: 0, sessionId: "s1" },
                    { entry, index: 1, sessionId: "s1" },
                ],
                sid("s1"),
            ),
        ).toHaveLength(2);
    });
});
