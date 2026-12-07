import type { SplitDockZone } from "./tree";

export interface ComputeDockZoneOptions {
    readonly allowedZones?: readonly SplitDockZone[] | undefined;
    readonly edgeThreshold?: number | undefined;
}

export interface DockTargetRect {
    readonly height: number;
    readonly left: number;
    readonly top: number;
    readonly width: number;
}

export interface SplitDataTransferLike {
    dropEffect: string;
    effectAllowed: string;
    getData(format: string): string;
    setData(format: string, data: string): void;
    readonly types: readonly string[];
}

export const ALL_DOCK_ZONES: readonly SplitDockZone[] = ["left", "right", "top", "bottom", "center"];

export const SPLIT_PANEL_DRAG_MIME = "application/x-split-panel";

const DEFAULT_EDGE_THRESHOLD = 0.25;
const MIN_EDGE_THRESHOLD = 0.05;
const MAX_EDGE_THRESHOLD = 0.45;

/**
 * Determine which dock zone (`left`, `right`, `top`, `bottom`, or `center`) a pointer coordinates
 * point to inside `rect`. Corner overlaps resolve deterministically to the nearest edge.
 */
export function computeDockZone(
    rect: DockTargetRect,
    clientX: number,
    clientY: number,
    options?: ComputeDockZoneOptions,
): null | SplitDockZone {
    if (
        !Number.isFinite(rect.left) ||
        !Number.isFinite(rect.top) ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height) ||
        !Number.isFinite(clientX) ||
        !Number.isFinite(clientY) ||
        rect.width <= 0 ||
        rect.height <= 0
    ) {
        return null;
    }
    if (
        clientX < rect.left ||
        clientX > rect.left + rect.width ||
        clientY < rect.top ||
        clientY > rect.top + rect.height
    ) {
        return null;
    }

    const allowed = new Set<SplitDockZone>(options?.allowedZones ?? ALL_DOCK_ZONES);
    if (allowed.size === 0) {
        return null;
    }

    const rawThreshold = options?.edgeThreshold ?? DEFAULT_EDGE_THRESHOLD;
    const threshold = Number.isFinite(rawThreshold)
        ? Math.min(MAX_EDGE_THRESHOLD, Math.max(MIN_EDGE_THRESHOLD, rawThreshold))
        : DEFAULT_EDGE_THRESHOLD;

    const edgeDistances: readonly { readonly distance: number; readonly zone: Exclude<SplitDockZone, "center"> }[] = [
        { distance: (clientX - rect.left) / rect.width, zone: "left" },
        { distance: (rect.left + rect.width - clientX) / rect.width, zone: "right" },
        { distance: (clientY - rect.top) / rect.height, zone: "top" },
        { distance: (rect.top + rect.height - clientY) / rect.height, zone: "bottom" },
    ];

    let bestEdge: { readonly distance: number; readonly zone: Exclude<SplitDockZone, "center"> } | null = null;
    for (const candidate of edgeDistances) {
        if (!allowed.has(candidate.zone) || candidate.distance > threshold) {
            continue;
        }
        if (bestEdge === null || candidate.distance < bestEdge.distance) {
            bestEdge = candidate;
        }
    }

    if (bestEdge !== null) {
        return bestEdge.zone;
    }

    return allowed.has("center") ? "center" : null;
}

/** Check whether an active drag carries `mimeType` without reading restricted drag data during `dragover`. */
export function hasSplitDragType(dataTransfer: Pick<SplitDataTransferLike, "types">, mimeType: string): boolean {
    const normalized = mimeType.toLowerCase();
    return dataTransfer.types.includes(mimeType) || dataTransfer.types.includes(normalized);
}

/** Read a non-empty payload for `mimeType` from `dataTransfer`, or return `null`. */
export function readSplitDragPayload(
    dataTransfer: Pick<SplitDataTransferLike, "getData">,
    mimeType: string,
): null | string {
    const raw = dataTransfer.getData(mimeType);
    return raw.length > 0 ? raw : null;
}

/** Write a panel or custom payload onto a native HTML5 `DataTransfer` object. */
export function writeSplitDragPayload(
    dataTransfer: Pick<SplitDataTransferLike, "effectAllowed" | "setData">,
    mimeType: string,
    payload: string,
): void {
    dataTransfer.effectAllowed = "move";
    dataTransfer.setData(mimeType, payload);
}
