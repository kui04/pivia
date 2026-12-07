import { describe, expect, it } from "vitest";

import { isAbortError } from "./errors";

describe("isAbortError", () => {
    it("accepts every carrier of an abort name", () => {
        expect(isAbortError(new DOMException("Aborted", "AbortError"))).toBe(true);
        expect(isAbortError({ name: "AbortError" })).toBe(true);
        expect(isAbortError({ message: "The operation was aborted.", name: "AbortError" })).toBe(true);
        expect(isAbortError(Object.assign(Object.create(null), { name: "AbortError" }))).toBe(true);
    });

    it("rejects other errors and values that are not objects", () => {
        expect(isAbortError(new Error("boom"))).toBe(false);
        expect(isAbortError(new DOMException("Timed out", "TimeoutError"))).toBe(false);
        expect(isAbortError(null)).toBe(false);
        expect(isAbortError(undefined)).toBe(false);
        expect(isAbortError("AbortError")).toBe(false);
        expect(isAbortError(42)).toBe(false);
        expect(isAbortError([])).toBe(false);
    });
});
