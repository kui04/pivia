import type { Static } from "typebox";

import { describe, expect, expectTypeOf, it } from "vitest";

import type {
    HighlightTokenLinesSchema,
    HighlightTokenSchema,
    HighlightWorkerRequestSchema,
    HighlightWorkerResponseSchema,
} from "./protocol";

import {
    type HighlightToken,
    type HighlightTokenLines,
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
        expect(parseHighlightWorkerRequest({ id: Number.MAX_SAFE_INTEGER + 1, kind: "cancel" })).toBeUndefined();
        expect(parseHighlightWorkerRequest(null)).toBeUndefined();
    });

    it("rejects a message with an unknown property", () => {
        expect(parseHighlightWorkerRequest({ extra: true, id: 4, kind: "cancel" })).toBeUndefined();
        expect(
            parseHighlightWorkerRequest({ code: "x", extra: true, grammarId: "ts", id: 1, kind: "highlight" }),
        ).toBeUndefined();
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

    it("accepts a token whose htmlStyle is explicitly undefined", () => {
        const result: HighlightWorkerResponse = {
            id: 4,
            kind: "result",
            tokens: [[{ content: "x", htmlStyle: undefined, offset: 0 }]],
        };

        expect(parseHighlightWorkerResponse(result)).toEqual(result);
    });

    it("rejects a message with an unknown property", () => {
        expect(parseHighlightWorkerResponse({ extra: true, id: 2, kind: "cancelled" })).toBeUndefined();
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
        expect(
            parseHighlightWorkerResponse({
                id: 1,
                kind: "result",
                tokens: [[{ color: "#fff", content: "x", offset: 0 }]],
            }),
        ).toBeUndefined();
        expect(
            parseHighlightWorkerResponse({
                id: 1,
                kind: "result",
                tokens: [[{ content: "x", htmlStyle: [], offset: 0 }]],
            }),
        ).toBeUndefined();
        expect(parseHighlightWorkerResponse({ id: 1, kind: "result", tokens: [["x"]] })).toBeUndefined();
        expect(parseHighlightWorkerResponse({ id: 1, kind: "error", message: 1 })).toBeUndefined();
    });
});

/**
 * True when each type accepts every value of the other.
 *
 * The tuples keep the conditional types from distributing over the members of a union.
 */
type Interchangeable<Left, Right> = [Left] extends [Right] ? ([Right] extends [Left] ? true : false) : false;

/** Keys of every member of a union, so a field that belongs to one member only is still compared. */
type MemberKeys<Union> = Union extends unknown ? keyof Union : never;

describe("highlight worker protocol types", () => {
    it("keeps each schema interchangeable with its declared message type", () => {
        expectTypeOf<
            Interchangeable<Static<typeof HighlightWorkerRequestSchema>, HighlightWorkerRequest>
        >().toEqualTypeOf<true>();
        expectTypeOf<
            Interchangeable<Static<typeof HighlightWorkerResponseSchema>, HighlightWorkerResponse>
        >().toEqualTypeOf<true>();
        expectTypeOf<Interchangeable<Static<typeof HighlightTokenSchema>, HighlightToken>>().toEqualTypeOf<true>();
        expectTypeOf<
            Interchangeable<Static<typeof HighlightTokenLinesSchema>, HighlightTokenLines>
        >().toEqualTypeOf<true>();
    });

    it("keeps every field of a declared type in its schema and no other field", () => {
        expectTypeOf<MemberKeys<Static<typeof HighlightWorkerRequestSchema>>>().toEqualTypeOf<
            MemberKeys<HighlightWorkerRequest>
        >();
        expectTypeOf<MemberKeys<Static<typeof HighlightWorkerResponseSchema>>>().toEqualTypeOf<
            MemberKeys<HighlightWorkerResponse>
        >();
        expectTypeOf<MemberKeys<Static<typeof HighlightTokenSchema>>>().toEqualTypeOf<keyof HighlightToken>();
    });
});
