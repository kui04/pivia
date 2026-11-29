import { describe, expect, it } from "vitest";

import {
    type HighlightWorkerRequest,
    type HighlightWorkerResponse,
    parseHighlightWorkerRequest,
    parseHighlightWorkerResponse,
} from "./protocol";

describe("parseHighlightWorkerRequest", () => {
    it("accepts a highlight request and a cancel request", () => {
        const highlight: HighlightWorkerRequest = {
            code: "const a = 1;",
            grammarId: "typescript",
            id: 3,
            kind: "highlight",
        };

        expect(parseHighlightWorkerRequest(highlight)).toEqual(highlight);
        expect(parseHighlightWorkerRequest({ id: 4, kind: "cancel" })).toEqual({ id: 4, kind: "cancel" });
    });

    it("rejects an unknown kind and a malformed id", () => {
        expect(parseHighlightWorkerRequest({ code: "x", grammarId: "ts", id: 1, kind: "unknown" })).toBeUndefined();
        expect(parseHighlightWorkerRequest({ id: 0, kind: "cancel" })).toBeUndefined();
        expect(parseHighlightWorkerRequest({ id: 1.5, kind: "cancel" })).toBeUndefined();
        expect(parseHighlightWorkerRequest({ id: Number.NaN, kind: "cancel" })).toBeUndefined();
        expect(parseHighlightWorkerRequest(null)).toBeUndefined();
    });

    it("rejects a highlight request with a non-string code or grammar", () => {
        expect(parseHighlightWorkerRequest({ code: 1, grammarId: "ts", id: 1, kind: "highlight" })).toBeUndefined();
        expect(parseHighlightWorkerRequest({ code: "x", grammarId: null, id: 1, kind: "highlight" })).toBeUndefined();
    });
});

describe("parseHighlightWorkerResponse", () => {
    const tokens = [[{ content: "const", htmlStyle: { "--shiki-light": "#000" }, offset: 0 }]];

    it("accepts a result, a cancellation, and an error", () => {
        const result: HighlightWorkerResponse = { id: 1, kind: "result", tokens };

        expect(parseHighlightWorkerResponse(result)).toEqual(result);
        expect(parseHighlightWorkerResponse({ id: 2, kind: "cancelled" })).toEqual({ id: 2, kind: "cancelled" });
        expect(parseHighlightWorkerResponse({ id: 3, kind: "error", message: "boom" })).toEqual({
            id: 3,
            kind: "error",
            message: "boom",
        });
    });

    it("rejects malformed tokens", () => {
        expect(
            parseHighlightWorkerResponse({ id: 1, kind: "result", tokens: [[{ content: "x", offset: -1 }]] }),
        ).toBeUndefined();
        expect(
            parseHighlightWorkerResponse({
                id: 1,
                kind: "result",
                tokens: [[{ content: "x", htmlStyle: { "--shiki-light": 1 }, offset: 0 }]],
            }),
        ).toBeUndefined();
        expect(parseHighlightWorkerResponse({ id: 1, kind: "result", tokens: [["x"]] })).toBeUndefined();
        expect(parseHighlightWorkerResponse({ id: 1, kind: "error", message: 1 })).toBeUndefined();
    });
});
