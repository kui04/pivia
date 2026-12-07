import { describe, expect, it } from "vitest";

import type { TranscriptItem } from "../../store";

import { orphansCollapsedRows, removeMissingRows, rowShape } from "./collapsed-rows";

function userRow(id: string): TranscriptItem {
    return { id, images: [], kind: "user", text: id };
}

describe("collapsed-rows", () => {
    it("detects orphaned row shapes and prunes only missing collapsed ids", () => {
        const initial = [userRow("r1"), userRow("r2"), userRow("r3")];
        const appended = [...initial, userRow("r4")];
        expect(orphansCollapsedRows(rowShape(initial), rowShape(appended))).toBe(false);

        const compacted = [userRow("r2"), userRow("r3")];
        expect(orphansCollapsedRows(rowShape(initial), rowShape(compacted))).toBe(true);

        const collapsed = new Set(["r1", "r2"]);
        const pruned = removeMissingRows(collapsed, compacted);
        expect([...pruned]).toEqual(["r2"]);
        expect(removeMissingRows(pruned, compacted)).toBe(pruned);
    });
});
