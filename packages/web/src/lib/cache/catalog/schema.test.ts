import { describe, expect, it } from "vitest";

import { makeCatalogSnapshot, makeSessionSummary } from "@/test/fixtures";

import { parseCatalogRecord } from "./schema";

describe("catalog schema parser", () => {
    it("validates the single-record wrapper", () => {
        const snapshot = makeCatalogSnapshot({ sessions: [makeSessionSummary("s1")] });
        expect(parseCatalogRecord({ key: "default", value: snapshot }, "default")).toEqual({
            key: "default",
            value: snapshot,
        });
        expect(parseCatalogRecord({ key: "other", value: snapshot }, "default")).toBeNull();
        expect(parseCatalogRecord({ key: "default", value: { sessions: "bad" } }, "default")).toBeNull();
    });
});
