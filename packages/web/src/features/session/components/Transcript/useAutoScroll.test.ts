import { describe, expect, it } from "vitest";

import {
    bottomOffset,
    edgesAfterWrite,
    measureScrollEdges,
    pinAfterJump,
    resolveScroll,
    type ScrollMetrics,
    type ScrollResolutionInput,
} from "./useAutoScroll";

const AT_TOP: ScrollMetrics = { clientHeight: 200, scrollHeight: 500, scrollTop: 0 };
const AT_BOTTOM: ScrollMetrics = { clientHeight: 200, scrollHeight: 500, scrollTop: 300 };
const MID_SCROLL: ScrollMetrics = { clientHeight: 200, scrollHeight: 520, scrollTop: 120 };

function resolve(overrides: Partial<ScrollResolutionInput>): ReturnType<typeof resolveScroll> {
    return resolveScroll({
        initialBottom: false,
        metrics: AT_BOTTOM,
        pin: "pinned",
        settling: true,
        signal: { kind: "layout" },
        streaming: true,
        ...overrides,
    });
}

describe("measureScrollEdges", () => {
    it("hides fades when there is no overflow or clientHeight is zero", () => {
        expect(measureScrollEdges({ clientHeight: 0, scrollHeight: 400, scrollTop: 40 })).toEqual({
            atBottom: true,
            fadeBottom: false,
            fadeTop: false,
        });
        expect(measureScrollEdges({ clientHeight: 200, scrollHeight: 200, scrollTop: 0 })).toEqual({
            atBottom: true,
            fadeBottom: false,
            fadeTop: false,
        });
    });

    it("computes fades and absorbs sub-pixel edge tolerance", () => {
        expect(measureScrollEdges({ clientHeight: 200, scrollHeight: 500, scrollTop: 1.5 })).toEqual({
            atBottom: false,
            fadeBottom: true,
            fadeTop: false,
        });
        expect(measureScrollEdges({ clientHeight: 200, scrollHeight: 500, scrollTop: 298.5 })).toEqual({
            atBottom: true,
            fadeBottom: false,
            fadeTop: true,
        });
    });
});

describe("resolveScroll", () => {
    it("follows initial bottom while settling and unpins when user scrolls upward", () => {
        expect(bottomOffset(AT_TOP)).toBe(300);
        expect(pinAfterJump(true)).toBe("settling");

        const initial = resolve({ initialBottom: true, pin: "settling", signal: { kind: "attach" }, streaming: false });
        expect(initial.pin).toBe("settling");
        expect(initial.action).toEqual({ kind: "follow", top: 300 });

        const scrolledUp = resolve({
            metrics: MID_SCROLL,
            pin: "pinned",
            signal: { kind: "scroll", previousScrollTop: 180 },
        });
        expect(scrolledUp.pin).toBe("released");
        expect(scrolledUp.action).toEqual({ kind: "hold" });

        const clamped = edgesAfterWrite(
            AT_TOP,
            {
                action: { kind: "follow", top: 300 },
                edges: { atBottom: true, fadeBottom: false, fadeTop: true },
                pin: "pinned",
            },
            250,
        );
        expect(clamped.atBottom).toBe(false);
    });
});
