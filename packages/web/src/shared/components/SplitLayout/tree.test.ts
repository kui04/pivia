import { describe, expect, it } from "vitest";

import {
    closeLayoutPanel,
    computeSubtreeMinSize,
    createSplitLayout,
    dockExternalData,
    dockLayoutPanel,
    findLayoutPanel,
    focusLayoutPanel,
    listLayoutPanels,
    MAX_SPLIT_PANELS,
    splitLayoutPanel,
    type SplitTreeNode,
} from "./tree";

function createDeterministicIdGenerator(prefix = "id"): () => string {
    let counter = 0;
    return () => {
        counter += 1;
        return `${prefix}-${counter}`;
    };
}

describe("SplitLayout tree", () => {
    it("creates a single-panel layout focused on its root panel", () => {
        const nextId = createDeterministicIdGenerator("node");
        const layout = createSplitLayout({ title: "Main" }, { createId: nextId });

        expect(layout.root).toEqual({
            data: { title: "Main" },
            id: "node-1",
            kind: "panel",
        });
        expect(layout.focusedPanelId).toBe("node-1");
        expect(listLayoutPanels(layout.root)).toEqual([layout.root]);
        expect(findLayoutPanel(layout.root, "node-1")).toEqual(layout.root);
        expect(findLayoutPanel(layout.root, "missing")).toBeNull();
    });

    it("focuses an existing panel and returns the same reference for no-ops", () => {
        const nextId = createDeterministicIdGenerator("p");
        const initial = createSplitLayout("A", { createId: nextId });
        const split = splitLayoutPanel(initial, initial.focusedPanelId, "horizontal", "B", { createId: nextId });

        const panels = listLayoutPanels(split.root);
        expect(panels.map((panel) => panel.data)).toEqual(["A", "B"]);
        expect(split.focusedPanelId).toBe(panels[1]?.id);

        const focusedFirst = focusLayoutPanel(split, panels[0]!.id);
        expect(focusedFirst.focusedPanelId).toBe(panels[0]?.id);
        expect(focusLayoutPanel(focusedFirst, panels[0]!.id)).toBe(focusedFirst);
        expect(focusLayoutPanel(focusedFirst, "nonexistent")).toBe(focusedFirst);
    });

    it("splits before or after the target panel and enforces valid maxPanels", () => {
        const nextId = createDeterministicIdGenerator("s");
        let layout = createSplitLayout("0", { createId: nextId });
        const firstId = layout.focusedPanelId;

        layout = splitLayoutPanel(layout, firstId, "horizontal", "left-of-0", {
            createId: nextId,
            placement: "before",
        });
        expect(listLayoutPanels(layout.root).map((panel) => panel.data)).toEqual(["left-of-0", "0"]);

        for (let i = 2; i < MAX_SPLIT_PANELS; i += 1) {
            layout = splitLayoutPanel(layout, layout.focusedPanelId, "vertical", String(i), {
                createId: nextId,
                maxPanels: Number.NaN,
            });
        }
        expect(listLayoutPanels(layout.root)).toHaveLength(MAX_SPLIT_PANELS);

        const capped = splitLayoutPanel(layout, layout.focusedPanelId, "horizontal", "overflow", {
            createId: nextId,
        });
        expect(capped).toBe(layout);
    });

    it("closes a panel, collapses its parent branch, and preserves valid focus", () => {
        const nextId = createDeterministicIdGenerator("c");
        const initial = createSplitLayout("A", { createId: nextId });
        const withB = splitLayoutPanel(initial, initial.focusedPanelId, "horizontal", "B", { createId: nextId });
        const panels = listLayoutPanels(withB.root);
        const panelA = panels[0]!;
        const panelB = panels[1]!;

        const withC = splitLayoutPanel(withB, panelB.id, "vertical", "C", { createId: nextId });
        const closedB = closeLayoutPanel(withC, panelB.id);

        expect(listLayoutPanels(closedB.root).map((panel) => panel.data)).toEqual(["A", "C"]);
        expect(closedB.focusedPanelId).toBe(withC.focusedPanelId);

        const closedC = closeLayoutPanel(closedB, closedB.focusedPanelId);
        expect(closedC.root).toEqual(panelA);
        expect(closedC.focusedPanelId).toBe(panelA.id);

        // The last remaining panel stays mounted.
        expect(closeLayoutPanel(closedC, panelA.id)).toBe(closedC);
        expect(closeLayoutPanel(closedC, "missing")).toBe(closedC);
    });

    it("swaps panel payloads on center dock, moves panels on edge dock, and ignores missing ids", () => {
        const nextId = createDeterministicIdGenerator("d");
        const initial = createSplitLayout("A", { createId: nextId });
        const split = splitLayoutPanel(initial, initial.focusedPanelId, "horizontal", "B", { createId: nextId });
        const [panelA, panelB] = listLayoutPanels(split.root);
        const withC = splitLayoutPanel(split, panelB!.id, "vertical", "C", { createId: nextId });
        const panelC = listLayoutPanels(withC.root).find((panel) => panel.data === "C")!;

        expect(dockLayoutPanel(withC, "missing", panelC.id, "left")).toBe(withC);
        expect(dockLayoutPanel(withC, panelA!.id, "missing", "left")).toBe(withC);

        // Center dock swaps data in place and focuses target.
        const swapped = dockLayoutPanel(withC, panelA!.id, panelC.id, "center");
        expect(listLayoutPanels(swapped.root).map((panel) => panel.data)).toEqual(["C", "B", "A"]);
        expect(swapped.focusedPanelId).toBe(panelC.id);

        // Self-drop is a no-op.
        expect(dockLayoutPanel(swapped, panelA!.id, panelA!.id, "left")).toBe(swapped);

        // Edge dock moves source next to target and collapses the vacated branch.
        const moved = dockLayoutPanel(withC, panelA!.id, panelC.id, "right", { createId: nextId });
        expect(listLayoutPanels(moved.root).map((panel) => panel.data)).toEqual(["B", "C", "A"]);
        expect(moved.focusedPanelId).toBe(panelA!.id);

        // Sibling dock (only two panels total) swaps orientation cleanly.
        const twoPanels = splitLayoutPanel(initial, initial.focusedPanelId, "horizontal", "B", { createId: nextId });
        const [left, right] = listLayoutPanels(twoPanels.root);
        const stacked = dockLayoutPanel(twoPanels, left!.id, right!.id, "bottom", { createId: nextId });
        expect(stacked.root.kind).toBe("branch");
        if (stacked.root.kind === "branch") {
            expect(stacked.root.axis).toBe("vertical");
        }
        expect(listLayoutPanels(stacked.root).map((panel) => panel.data)).toEqual(["B", "A"]);
    });

    it("docks external data onto center or edge zones and respects maxPanels and missing targets", () => {
        const nextId = createDeterministicIdGenerator("ext");
        const initial = createSplitLayout("A", { createId: nextId });
        const targetId = initial.focusedPanelId;

        expect(dockExternalData(initial, "missing", "center", "B")).toBe(initial);

        const replaced = dockExternalData(initial, targetId, "center", "B");
        expect(listLayoutPanels(replaced.root).map((panel) => panel.data)).toEqual(["B"]);
        expect(replaced.focusedPanelId).toBe(targetId);

        const splitTop = dockExternalData(replaced, targetId, "top", "Top", { createId: nextId });
        expect(listLayoutPanels(splitTop.root).map((panel) => panel.data)).toEqual(["Top", "B"]);
        expect(splitTop.root.kind === "branch" && splitTop.root.axis).toBe("vertical");

        // Edge split is blocked at maxPanels=2, while center replacement still works.
        expect(dockExternalData(splitTop, targetId, "right", "Extra", { createId: nextId, maxPanels: 2 })).toBe(
            splitTop,
        );
        const swappedAtCap = dockExternalData(splitTop, targetId, "center", "Replaced", {
            createId: nextId,
            maxPanels: 2,
        });
        expect(listLayoutPanels(swappedAtCap.root).map((panel) => panel.data)).toEqual(["Top", "Replaced"]);
    });

    it("computes subtree minimum dimensions along horizontal and vertical axes", () => {
        const tree: SplitTreeNode<string> = {
            axis: "horizontal",
            first: {
                axis: "vertical",
                first: { data: "TL", id: "tl", kind: "panel" },
                id: "left-branch",
                kind: "branch",
                second: { data: "BL", id: "bl", kind: "panel" },
            },
            id: "root",
            kind: "branch",
            second: { data: "R", id: "r", kind: "panel" },
        };

        // Horizontal: left vertical stack needs 240px width + right panel needs 240px width = 480px.
        expect(computeSubtreeMinSize(tree, "horizontal", 240, 160)).toBe(480);
        // Vertical: left vertical stack needs 2 * 160px = 320px vs right panel 160px -> max = 320px.
        expect(computeSubtreeMinSize(tree, "vertical", 240, 160)).toBe(320);
    });
});
