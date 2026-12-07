import { describe, expect, it } from "vitest";

import { computeDockZone, hasSplitDragType, readSplitDragPayload, writeSplitDragPayload } from "./dock";

const RECT = { height: 200, left: 100, top: 50, width: 400 };

describe("SplitLayout dock", () => {
    it("returns null outside the target rectangle or for invalid/non-finite dimensions", () => {
        expect(computeDockZone(RECT, 99, 100)).toBeNull();
        expect(computeDockZone(RECT, 501, 100)).toBeNull();
        expect(computeDockZone(RECT, 200, 49)).toBeNull();
        expect(computeDockZone(RECT, 200, 251)).toBeNull();
        expect(computeDockZone({ height: 0, left: 0, top: 0, width: 100 }, 50, 0)).toBeNull();
        expect(computeDockZone({ height: 100, left: 0, top: 0, width: -10 }, 0, 50)).toBeNull();
        expect(computeDockZone(RECT, Number.NaN, 150)).toBeNull();
        expect(computeDockZone(RECT, 200, Number.POSITIVE_INFINITY)).toBeNull();
        expect(computeDockZone({ ...RECT, width: Number.NaN }, 200, 150)).toBeNull();
    });

    it("resolves all five dock zones deterministically including boundaries and corners", () => {
        expect(computeDockZone(RECT, 300, 150)).toBe("center");
        expect(computeDockZone(RECT, 100, 150)).toBe("left");
        expect(computeDockZone(RECT, 500, 150)).toBe("right");
        expect(computeDockZone(RECT, 300, 50)).toBe("top");
        expect(computeDockZone(RECT, 300, 250)).toBe("bottom");

        // Closer to top edge than left edge in top-left corner -> top.
        expect(computeDockZone(RECT, 140, 55)).toBe("top");
        // Closer to left edge than top edge in top-left corner -> left.
        expect(computeDockZone(RECT, 105, 80)).toBe("left");
    });

    it("clamps edgeThreshold and falls back cleanly for non-finite thresholds", () => {
        // Default 0.25 puts x=140 (0.1) in left, whereas threshold=0.05 keeps x=140 in center.
        expect(computeDockZone(RECT, 140, 150, { edgeThreshold: 0.01 })).toBe("center");
        expect(computeDockZone(RECT, 110, 150, { edgeThreshold: 0.01 })).toBe("left");

        // Clamped max threshold 0.45 puts x=260 (0.4) in left.
        expect(computeDockZone(RECT, 260, 150, { edgeThreshold: 0.9 })).toBe("left");

        // Non-finite threshold falls back to default 0.25.
        expect(computeDockZone(RECT, 180, 150, { edgeThreshold: Number.NaN })).toBe("left");
        expect(computeDockZone(RECT, 220, 150, { edgeThreshold: Number.NaN })).toBe("center");
    });

    it("respects allowedZones and returns null when center is excluded while hovering center", () => {
        expect(computeDockZone(RECT, 110, 150, { allowedZones: ["center"] })).toBe("center");
        expect(computeDockZone(RECT, 110, 150, { allowedZones: ["right", "top"] })).toBeNull();
        expect(computeDockZone(RECT, 300, 150, { allowedZones: ["left", "right"] })).toBeNull();
        expect(computeDockZone(RECT, 110, 150, { allowedZones: [] })).toBeNull();
    });

    it("writes and reads typed drag payloads including case-insensitive MIME checks", () => {
        const store = new Map<string, string>();
        let dragEffect = "none";
        const dataTransfer = {
            get dropEffect() {
                return dragEffect;
            },
            set dropEffect(value: string) {
                dragEffect = value;
            },
            effectAllowed: "uninitialized",
            getData: (type: string) => store.get(type) ?? "",
            setData: (type: string, value: string) => {
                store.set(type.toLowerCase(), value);
            },
            get types() {
                return [...store.keys()];
            },
        };

        writeSplitDragPayload(dataTransfer, "application/x-Test-Panel", "panel-1");
        expect(dataTransfer.effectAllowed).toBe("move");
        expect(hasSplitDragType(dataTransfer, "application/x-Test-Panel")).toBe(true);
        expect(hasSplitDragType(dataTransfer, "application/x-other")).toBe(false);
        expect(readSplitDragPayload(dataTransfer, "application/x-test-panel")).toBe("panel-1");
        expect(readSplitDragPayload(dataTransfer, "application/x-other")).toBeNull();

        store.set("application/x-empty", "");
        expect(readSplitDragPayload(dataTransfer, "application/x-empty")).toBeNull();
    });
});
