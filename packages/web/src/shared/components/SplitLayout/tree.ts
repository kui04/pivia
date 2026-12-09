export type SplitAxis = "horizontal" | "vertical";

export interface SplitBranchNode<TData> {
    readonly axis: SplitAxis;
    readonly first: SplitTreeNode<TData>;
    readonly id: string;
    readonly kind: "branch";
    readonly second: SplitTreeNode<TData>;
}

export type SplitDockZone = "bottom" | "center" | "left" | "right" | "top";

export interface SplitLayoutState<TData> {
    readonly focusedPanelId: string;
    readonly root: SplitTreeNode<TData>;
}

export interface SplitPanelNode<TData> {
    readonly data: TData;
    readonly id: string;
    readonly kind: "panel";
}

export interface SplitPanelOptions extends SplitTreeOptions {
    readonly maxPanels?: number | undefined;
    readonly placement?: SplitPlacement | undefined;
}

export type SplitPlacement = "after" | "before";

export type SplitTreeNode<TData> = SplitBranchNode<TData> | SplitPanelNode<TData>;

export interface SplitTreeOptions {
    readonly createId?: (() => string) | undefined;
}

export const MAX_SPLIT_PANELS = 8;

let fallbackIdCounter = 0;

/**
 * Remove `panelId` and collapse its parent branch into the surviving sibling.
 * The last remaining panel in a layout cannot be removed so the container never becomes empty.
 */
export function closeLayoutPanel<TData>(state: SplitLayoutState<TData>, panelId: string): SplitLayoutState<TData> {
    if (state.root.kind === "panel") {
        return state;
    }
    const removed = removePanelNode(state.root, panelId);
    if (removed.root === null || removed.root === state.root) {
        return state;
    }

    const nextFocused =
        state.focusedPanelId === panelId || findLayoutPanel(removed.root, state.focusedPanelId) === null
            ? (removed.fallbackFocusId ?? firstLayoutPanelId(removed.root))
            : state.focusedPanelId;

    return {
        focusedPanelId: nextFocused,
        root: removed.root,
    };
}

/**
 * Compute the minimum required pixel size of `node` along `axis` by summing children along the
 * same axis and taking the maximum across the perpendicular axis.
 */
export function computeSubtreeMinSize<TData>(
    node: SplitTreeNode<TData>,
    axis: SplitAxis,
    minWidthPx: number,
    minHeightPx: number,
): number {
    if (node.kind === "panel") {
        return axis === "horizontal" ? minWidthPx : minHeightPx;
    }
    const firstMin = computeSubtreeMinSize(node.first, axis, minWidthPx, minHeightPx);
    const secondMin = computeSubtreeMinSize(node.second, axis, minWidthPx, minHeightPx);
    return node.axis === axis ? firstMin + secondMin : Math.max(firstMin, secondMin);
}

/** Create a single-panel layout focused on its root panel. */
export function createSplitLayout<TData>(initialData: TData, options?: SplitTreeOptions): SplitLayoutState<TData> {
    const createId = options?.createId ?? defaultCreateId;
    const rootId = createId();
    return {
        focusedPanelId: rootId,
        root: {
            data: initialData,
            id: rootId,
            kind: "panel",
        },
    };
}

/**
 * Dock external data onto `targetPanelId` at `zone`.
 *
 * - `"center"` replaces `targetPanelId`'s data and focuses it.
 * - Edge zones split `targetPanelId` with a new panel holding `data` (respecting `maxPanels`).
 */
export function dockExternalData<TData>(
    state: SplitLayoutState<TData>,
    targetPanelId: string,
    zone: SplitDockZone,
    data: TData,
    options?: SplitPanelOptions,
): SplitLayoutState<TData> {
    if (findLayoutPanel(state.root, targetPanelId) === null) {
        return state;
    }
    if (zone === "center") {
        return {
            focusedPanelId: targetPanelId,
            root: mapPanelDataNode(state.root, (current, panel) => (panel.id === targetPanelId ? data : current)),
        };
    }

    const { axis, placement } = resolveDockDirection(zone);
    return splitLayoutPanel(state, targetPanelId, axis, data, {
        ...options,
        placement,
    });
}

/**
 * Dock an existing `sourcePanelId` onto `targetPanelId` at `zone`.
 *
 * - `"center"` swaps the two panels' payloads in place and focuses `targetPanelId`.
 * - `"left" | "right" | "top" | "bottom"` moves `sourcePanelId` next to `targetPanelId`, collapsing
 *   the vacated branch and focusing `sourcePanelId`.
 */
export function dockLayoutPanel<TData>(
    state: SplitLayoutState<TData>,
    sourcePanelId: string,
    targetPanelId: string,
    zone: SplitDockZone,
    options?: SplitTreeOptions,
): SplitLayoutState<TData> {
    if (sourcePanelId === targetPanelId) {
        return state;
    }

    const source = findLayoutPanel(state.root, sourcePanelId);
    const target = findLayoutPanel(state.root, targetPanelId);
    if (source === null || target === null) {
        return state;
    }

    if (zone === "center") {
        return {
            focusedPanelId: targetPanelId,
            root: swapPanelPayloads(state.root, source, target),
        };
    }

    const removed = removePanelNode(state.root, sourcePanelId);
    if (removed.root === null) {
        return state;
    }

    const createId = options?.createId ?? defaultCreateId;
    const { axis, placement } = resolveDockDirection(zone);
    const movedPanel: SplitPanelNode<TData> = {
        data: source.data,
        id: source.id,
        kind: "panel",
    };

    const nextRoot = insertSiblingNextToPanel(removed.root, targetPanelId, axis, movedPanel, placement, createId);

    return {
        focusedPanelId: source.id,
        root: nextRoot,
    };
}

/** Find a leaf panel by id, or return `null` when absent. */
export function findLayoutPanel<TData>(root: SplitTreeNode<TData>, panelId: string): null | SplitPanelNode<TData> {
    if (root.kind === "panel") {
        return root.id === panelId ? root : null;
    }
    return findLayoutPanel(root.first, panelId) ?? findLayoutPanel(root.second, panelId);
}

/** Find the first leaf panel matching `predicate` in depth-first order, or return `null`. */
export function findLayoutPanelBy<TData>(
    root: SplitTreeNode<TData>,
    predicate: (panel: SplitPanelNode<TData>) => boolean,
): null | SplitPanelNode<TData> {
    if (root.kind === "panel") {
        return predicate(root) ? root : null;
    }
    return findLayoutPanelBy(root.first, predicate) ?? findLayoutPanelBy(root.second, predicate);
}

/** Return the id of the first (top-leftmost) leaf panel in `root`. */
export function firstLayoutPanelId<TData>(root: SplitTreeNode<TData>): string {
    return root.kind === "panel" ? root.id : firstLayoutPanelId(root.first);
}

/** Move focus to `panelId` if it exists in `state`; otherwise return `state` unchanged. */
export function focusLayoutPanel<TData>(state: SplitLayoutState<TData>, panelId: string): SplitLayoutState<TData> {
    if (state.focusedPanelId === panelId || findLayoutPanel(state.root, panelId) === null) {
        return state;
    }
    return { ...state, focusedPanelId: panelId };
}

/** List all leaf panels in visual depth-first order (first branch before second). */
export function listLayoutPanels<TData>(root: SplitTreeNode<TData>): readonly SplitPanelNode<TData>[] {
    if (root.kind === "panel") {
        return [root];
    }
    return [...listLayoutPanels(root.first), ...listLayoutPanels(root.second)];
}

/**
 * Transform every leaf panel's payload via `mapper`, preserving structural sharing.
 * Returns `state` unchanged when every panel produces an `Object.is`-identical payload.
 */
export function mapLayoutPanelData<TData>(
    state: SplitLayoutState<TData>,
    mapper: (data: TData, panel: SplitPanelNode<TData>) => TData,
): SplitLayoutState<TData> {
    const nextRoot = mapPanelDataNode(state.root, mapper);
    return nextRoot === state.root ? state : { ...state, root: nextRoot };
}

/** Normalize a caller-supplied panel cap to a positive integer, falling back to `MAX_SPLIT_PANELS`. */
export function normalizeMaxPanels(maxPanels?: number): number {
    if (maxPanels === undefined || !Number.isFinite(maxPanels) || maxPanels < 1) {
        return MAX_SPLIT_PANELS;
    }
    return Math.floor(maxPanels);
}

/**
 * Split `targetPanelId` along `axis`, creating a sibling leaf with `newData` and moving focus
 * to the newly created panel. Returns `state` unchanged if `targetPanelId` is missing or the
 * `maxPanels` limit has been reached.
 */
export function splitLayoutPanel<TData>(
    state: SplitLayoutState<TData>,
    targetPanelId: string,
    axis: SplitAxis,
    newData: TData,
    options?: SplitPanelOptions,
): SplitLayoutState<TData> {
    const maxPanels = normalizeMaxPanels(options?.maxPanels);
    if (findLayoutPanel(state.root, targetPanelId) === null) {
        return state;
    }
    if (listLayoutPanels(state.root).length >= maxPanels) {
        return state;
    }

    const createId = options?.createId ?? defaultCreateId;
    const newPanel: SplitPanelNode<TData> = {
        data: newData,
        id: createId(),
        kind: "panel",
    };
    const nextRoot = insertSiblingNextToPanel(
        state.root,
        targetPanelId,
        axis,
        newPanel,
        options?.placement ?? "after",
        createId,
    );

    return {
        focusedPanelId: newPanel.id,
        root: nextRoot,
    };
}

function defaultCreateId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    fallbackIdCounter += 1;
    return `split-node-${fallbackIdCounter}`;
}

function insertSiblingNextToPanel<TData>(
    node: SplitTreeNode<TData>,
    targetPanelId: string,
    axis: SplitAxis,
    sibling: SplitPanelNode<TData>,
    placement: SplitPlacement,
    createId: () => string,
): SplitTreeNode<TData> {
    if (node.kind === "panel") {
        if (node.id !== targetPanelId) {
            return node;
        }
        return {
            axis,
            first: placement === "before" ? sibling : node,
            id: createId(),
            kind: "branch",
            second: placement === "before" ? node : sibling,
        };
    }

    const nextFirst = insertSiblingNextToPanel(node.first, targetPanelId, axis, sibling, placement, createId);
    const nextSecond = insertSiblingNextToPanel(node.second, targetPanelId, axis, sibling, placement, createId);
    return nextFirst === node.first && nextSecond === node.second
        ? node
        : { ...node, first: nextFirst, second: nextSecond };
}

function mapPanelDataNode<TData>(
    node: SplitTreeNode<TData>,
    mapper: (data: TData, panel: SplitPanelNode<TData>) => TData,
): SplitTreeNode<TData> {
    if (node.kind === "panel") {
        const nextData = mapper(node.data, node);
        return Object.is(nextData, node.data) ? node : { ...node, data: nextData };
    }
    const nextFirst = mapPanelDataNode(node.first, mapper);
    const nextSecond = mapPanelDataNode(node.second, mapper);
    return nextFirst === node.first && nextSecond === node.second
        ? node
        : { ...node, first: nextFirst, second: nextSecond };
}

function removePanelNode<TData>(
    node: SplitTreeNode<TData>,
    panelId: string,
): { readonly fallbackFocusId: null | string; readonly root: null | SplitTreeNode<TData> } {
    if (node.kind === "panel") {
        return node.id === panelId ? { fallbackFocusId: null, root: null } : { fallbackFocusId: null, root: node };
    }

    const firstResult = removePanelNode(node.first, panelId);
    if (firstResult.root === null) {
        return { fallbackFocusId: firstLayoutPanelId(node.second), root: node.second };
    }

    const secondResult = removePanelNode(node.second, panelId);
    if (secondResult.root === null) {
        return { fallbackFocusId: firstLayoutPanelId(node.first), root: node.first };
    }

    if (firstResult.root === node.first && secondResult.root === node.second) {
        return { fallbackFocusId: null, root: node };
    }

    return {
        fallbackFocusId: firstResult.fallbackFocusId ?? secondResult.fallbackFocusId,
        root: {
            ...node,
            first: firstResult.root,
            second: secondResult.root,
        },
    };
}

function resolveDockDirection(zone: Exclude<SplitDockZone, "center">): {
    readonly axis: SplitAxis;
    readonly placement: SplitPlacement;
} {
    switch (zone) {
        case "bottom":
            return { axis: "vertical", placement: "after" };
        case "left":
            return { axis: "horizontal", placement: "before" };
        case "right":
            return { axis: "horizontal", placement: "after" };
        case "top":
            return { axis: "vertical", placement: "before" };
    }
}

function swapPanelPayloads<TData>(
    node: SplitTreeNode<TData>,
    panelA: SplitPanelNode<TData>,
    panelB: SplitPanelNode<TData>,
): SplitTreeNode<TData> {
    if (node.kind === "panel") {
        if (node.id === panelA.id) {
            return { ...node, data: panelB.data };
        }
        if (node.id === panelB.id) {
            return { ...node, data: panelA.data };
        }
        return node;
    }
    const nextFirst = swapPanelPayloads(node.first, panelA, panelB);
    const nextSecond = swapPanelPayloads(node.second, panelA, panelB);
    return nextFirst === node.first && nextSecond === node.second
        ? node
        : { ...node, first: nextFirst, second: nextSecond };
}
