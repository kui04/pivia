import { describe, expect, it } from "vitest";

import { isImeComposition, normalizeWheelDelta, prefersReducedMotion } from "./browser";

/** Builds only the fields the helper reads, because the Node test project has no DOM. */
function keyEvent(fields: { isComposing?: boolean; keyCode?: number }): KeyboardEvent {
    return { isComposing: false, keyCode: 0, ...fields } as unknown as KeyboardEvent;
}

describe("isImeComposition", () => {
    it("detects an active composition", () => {
        expect(isImeComposition(keyEvent({ isComposing: true, keyCode: 13 }))).toBe(true);
    });

    it("detects the WebKit commit keydown that reports keyCode 229 without isComposing", () => {
        expect(isImeComposition(keyEvent({ isComposing: false, keyCode: 229 }))).toBe(true);
    });

    it("passes a plain key", () => {
        expect(isImeComposition(keyEvent({ isComposing: false, keyCode: 13 }))).toBe(false);
    });
});

describe("normalizeWheelDelta", () => {
    it("multiplies a line delta by the line size and a page delta by the page size", () => {
        expect(normalizeWheelDelta(3, 1, 800, 16)).toBe(48);
        expect(normalizeWheelDelta(-1, 2, 800, 16)).toBe(-800);
    });

    it("passes a pixel delta through unchanged", () => {
        expect(normalizeWheelDelta(120, 0, 800, 16)).toBe(120);
    });
});

describe("prefersReducedMotion", () => {
    it("returns false when the Node test environment has no window", () => {
        expect(prefersReducedMotion()).toBe(false);
    });
});
