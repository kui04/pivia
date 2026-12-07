import {
    type Dispatch,
    type DragEvent,
    type DragEventHandler,
    type ReactElement,
    type SetStateAction,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import { ResizableGroup, ResizablePanel, ResizableSeparator } from "../Resizable";
import {
    ALL_DOCK_ZONES,
    computeDockZone,
    hasSplitDragType,
    readSplitDragPayload,
    SPLIT_PANEL_DRAG_MIME,
    writeSplitDragPayload,
} from "./dock";
import styles from "./SplitLayout.module.css";
import {
    computeSubtreeMinSize,
    type SplitAxis,
    type SplitDockZone,
    type SplitPanelNode,
    type SplitPlacement,
    type SplitTreeNode,
} from "./tree";

export interface SplitDragHandleProps {
    readonly draggable: boolean;
    readonly onDragEnd: DragEventHandler<HTMLElement>;
    readonly onDragStart: DragEventHandler<HTMLElement>;
}

export interface SplitExternalDropConfig<TData> {
    readonly allowedZones?:
        ((dataTransfer: DataTransfer, targetPanel: SplitPanelNode<TData>) => readonly SplitDockZone[]) | undefined;
    readonly canDrop: (dataTransfer: DataTransfer, targetPanel: SplitPanelNode<TData>) => boolean;
    readonly edgeThreshold?: number | undefined;
    readonly onDrop: (dataTransfer: DataTransfer, targetPanel: SplitPanelNode<TData>, zone: SplitDockZone) => void;
    readonly zoneLabel?: ((zone: SplitDockZone, targetPanel: SplitPanelNode<TData>) => string) | undefined;
}

export interface SplitPanelRenderMeta<TData> {
    readonly canClose: boolean;
    readonly canSplitColumn: boolean;
    readonly canSplitRow: boolean;
    readonly close: () => void;
    readonly dragHandleProps: SplitDragHandleProps;
    readonly focus: () => void;
    readonly focused: boolean;
    readonly panelCount: number;
    readonly split: (axis: SplitAxis, newData: TData, placement?: SplitPlacement) => void;
}

export interface SplitTreeProps<TData> {
    readonly draggingPanelId: null | string;
    readonly externalDrop?: SplitExternalDropConfig<TData> | undefined;
    readonly focusedPanelId: string;
    readonly maxPanels: number;
    readonly minPanelHeightPx: number;
    readonly minPanelWidthPx: number;
    readonly onClosePanel: (panelId: string) => void;
    readonly onDockPanel: (sourcePanelId: string, targetPanelId: string, zone: SplitDockZone) => void;
    readonly onDraggingPanelChange: (panelId: null | string) => void;
    readonly onFocusPanel: (panelId: string) => void;
    readonly onSplitPanel: (panelId: string, axis: SplitAxis, newData: TData, placement?: SplitPlacement) => void;
    readonly panelCount: number;
    readonly renderPanel: (panel: SplitPanelNode<TData>, meta: SplitPanelRenderMeta<TData>) => ReactElement;
    readonly root: SplitTreeNode<TData>;
}

interface ActiveDropState {
    readonly panelId: string;
    readonly zone: SplitDockZone;
}

interface SplitBranchSlotProps<TData> extends Omit<SplitTreeProps<TData>, "root"> {
    readonly activeDrop: ActiveDropState | null;
    readonly branch: Extract<SplitTreeNode<TData>, { readonly kind: "branch" }>;
    readonly onActiveDropChange: Dispatch<SetStateAction<ActiveDropState | null>>;
}

interface SplitLeafSlotProps<TData> extends Omit<SplitTreeProps<TData>, "root"> {
    readonly activeDrop: ActiveDropState | null;
    readonly onActiveDropChange: Dispatch<SetStateAction<ActiveDropState | null>>;
    readonly panel: SplitPanelNode<TData>;
}

interface SplitTreeNodeViewProps<TData> extends Omit<SplitTreeProps<TData>, "root"> {
    readonly activeDrop: ActiveDropState | null;
    readonly node: SplitTreeNode<TData>;
    readonly onActiveDropChange: Dispatch<SetStateAction<ActiveDropState | null>>;
}

/**
 * Recursive `react-resizable-panels` renderer for a {@link SplitTreeNode} tree with five-zone
 * drag-and-drop docking overlays.
 */
export function SplitTree<TData>({
    draggingPanelId,
    onDraggingPanelChange,
    root,
    ...props
}: SplitTreeProps<TData>): ReactElement {
    const [activeDrop, setActiveDrop] = useState<ActiveDropState | null>(null);

    useEffect(() => {
        if (activeDrop === null && draggingPanelId === null) {
            return;
        }
        // Clear orphaned dock previews when an external drag cancels with Escape or drops outside.
        const clearActiveDrag = (): void => {
            setActiveDrop(null);
            onDraggingPanelChange(null);
        };
        window.addEventListener("dragend", clearActiveDrag);
        window.addEventListener("drop", clearActiveDrag);
        return () => {
            window.removeEventListener("dragend", clearActiveDrag);
            window.removeEventListener("drop", clearActiveDrag);
        };
    }, [activeDrop, draggingPanelId, onDraggingPanelChange]);

    return (
        <SplitTreeNodeView
            activeDrop={activeDrop}
            draggingPanelId={draggingPanelId}
            node={root}
            onActiveDropChange={setActiveDrop}
            onDraggingPanelChange={onDraggingPanelChange}
            {...props}
        />
    );
}

function defaultDockLabel(zone: SplitDockZone, isInternalDrag: boolean): string {
    switch (zone) {
        case "bottom":
            return isInternalDrag ? "Move down" : "Split down";
        case "center":
            return isInternalDrag ? "Swap panels" : "Drop here";
        case "left":
            return isInternalDrag ? "Move left" : "Split left";
        case "right":
            return isInternalDrag ? "Move right" : "Split right";
        case "top":
            return isInternalDrag ? "Move up" : "Split up";
    }
}

function filterAllowedDockZones(
    zones: readonly SplitDockZone[],
    allowHorizontal: boolean,
    allowVertical: boolean,
): readonly SplitDockZone[] {
    return zones.filter((zone) => {
        if ((zone === "left" || zone === "right") && !allowHorizontal) {
            return false;
        }
        if ((zone === "top" || zone === "bottom") && !allowVertical) {
            return false;
        }
        return true;
    });
}

function SplitBranchSlot<TData>({
    activeDrop,
    branch,
    minPanelHeightPx,
    minPanelWidthPx,
    onActiveDropChange,
    ...rest
}: SplitBranchSlotProps<TData>): ReactElement {
    const firstMinSize = computeSubtreeMinSize(branch.first, branch.axis, minPanelWidthPx, minPanelHeightPx);
    const secondMinSize = computeSubtreeMinSize(branch.second, branch.axis, minPanelWidthPx, minPanelHeightPx);

    return (
        <ResizableGroup id={branch.id} orientation={branch.axis}>
            <ResizablePanel id={`${branch.id}:first`} minSize={firstMinSize}>
                <SplitTreeNodeView
                    activeDrop={activeDrop}
                    minPanelHeightPx={minPanelHeightPx}
                    minPanelWidthPx={minPanelWidthPx}
                    node={branch.first}
                    onActiveDropChange={onActiveDropChange}
                    {...rest}
                />
            </ResizablePanel>
            <ResizableSeparator
                aria-label={branch.axis === "horizontal" ? "Resize horizontal panels" : "Resize vertical panels"}
            />
            <ResizablePanel id={`${branch.id}:second`} minSize={secondMinSize}>
                <SplitTreeNodeView
                    activeDrop={activeDrop}
                    minPanelHeightPx={minPanelHeightPx}
                    minPanelWidthPx={minPanelWidthPx}
                    node={branch.second}
                    onActiveDropChange={onActiveDropChange}
                    {...rest}
                />
            </ResizablePanel>
        </ResizableGroup>
    );
}

function SplitLeafSlot<TData>({
    activeDrop,
    draggingPanelId,
    externalDrop,
    focusedPanelId,
    maxPanels,
    minPanelHeightPx,
    minPanelWidthPx,
    onActiveDropChange,
    onClosePanel,
    onDockPanel,
    onDraggingPanelChange,
    onFocusPanel,
    onSplitPanel,
    panel,
    panelCount,
    renderPanel,
}: SplitLeafSlotProps<TData>): ReactElement {
    const leafRef = useRef<HTMLDivElement | null>(null);
    const [dimensions, setDimensions] = useState<{ readonly height: number; readonly width: number } | null>(null);

    useEffect(() => {
        const element = leafRef.current;
        if (element === null || typeof ResizeObserver === "undefined") {
            return;
        }
        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry === undefined) {
                return;
            }
            const nextWidth = Math.round(entry.contentRect.width);
            const nextHeight = Math.round(entry.contentRect.height);
            setDimensions((prev) =>
                prev !== null && prev.width === nextWidth && prev.height === nextHeight
                    ? prev
                    : { height: nextHeight, width: nextWidth },
            );
        });
        observer.observe(element);
        return () => {
            observer.disconnect();
        };
    }, []);

    const hasRowRoom = dimensions === null || dimensions.width >= minPanelWidthPx * 2;
    const hasColumnRoom = dimensions === null || dimensions.height >= minPanelHeightPx * 2;
    const canAddPanel = panelCount < maxPanels;
    const canSplitRow = canAddPanel && hasRowRoom;
    const canSplitColumn = canAddPanel && hasColumnRoom;
    const focused = focusedPanelId === panel.id;
    const canClose = panelCount > 1;

    const handleFocus = useCallback(() => {
        onFocusPanel(panel.id);
    }, [onFocusPanel, panel.id]);

    const handleClose = useCallback(() => {
        onClosePanel(panel.id);
    }, [onClosePanel, panel.id]);

    const handleSplit = useCallback(
        (axis: SplitAxis, newData: TData, placement?: SplitPlacement) => {
            onSplitPanel(panel.id, axis, newData, placement);
        },
        [onSplitPanel, panel.id],
    );

    const dragHandleProps = useMemo<SplitDragHandleProps>(
        () => ({
            draggable: panelCount > 1,
            onDragEnd: () => {
                onDraggingPanelChange(null);
                onActiveDropChange(null);
            },
            onDragStart: (event) => {
                writeSplitDragPayload(event.dataTransfer, SPLIT_PANEL_DRAG_MIME, panel.id);
                onDraggingPanelChange(panel.id);
            },
        }),
        [onActiveDropChange, onDraggingPanelChange, panel.id, panelCount],
    );

    const resolveDropZone = useCallback(
        (event: DragEvent<HTMLDivElement>): { readonly isInternal: boolean; readonly zone: null | SplitDockZone } => {
            const element = leafRef.current;
            if (element === null) {
                return { isInternal: false, zone: null };
            }

            const isInternal = hasSplitDragType(event.dataTransfer, SPLIT_PANEL_DRAG_MIME) || draggingPanelId !== null;
            if (isInternal) {
                if (draggingPanelId === panel.id) {
                    return { isInternal: true, zone: null };
                }
                const allowed = filterAllowedDockZones(ALL_DOCK_ZONES, hasRowRoom, hasColumnRoom);
                const rect = element.getBoundingClientRect();
                return {
                    isInternal: true,
                    zone: computeDockZone(rect, event.clientX, event.clientY, { allowedZones: allowed }),
                };
            }

            if (externalDrop === undefined || !externalDrop.canDrop(event.dataTransfer, panel)) {
                return { isInternal: false, zone: null };
            }

            const baseAllowed = externalDrop.allowedZones?.(event.dataTransfer, panel) ?? ALL_DOCK_ZONES;
            const allowed = filterAllowedDockZones(baseAllowed, canSplitRow, canSplitColumn);
            const rect = element.getBoundingClientRect();
            return {
                isInternal: false,
                zone: computeDockZone(rect, event.clientX, event.clientY, {
                    allowedZones: allowed,
                    edgeThreshold: externalDrop.edgeThreshold,
                }),
            };
        },
        [canSplitColumn, canSplitRow, draggingPanelId, externalDrop, hasColumnRoom, hasRowRoom, panel],
    );

    const handleDragOver = useCallback(
        (event: DragEvent<HTMLDivElement>) => {
            const { zone } = resolveDropZone(event);
            if (zone === null) {
                onActiveDropChange((prev) => (prev?.panelId === panel.id ? null : prev));
                return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            onActiveDropChange((prev) =>
                prev?.panelId === panel.id && prev.zone === zone ? prev : { panelId: panel.id, zone },
            );
        },
        [onActiveDropChange, panel.id, resolveDropZone],
    );

    const handleDragLeave = useCallback(
        (event: DragEvent<HTMLDivElement>) => {
            const element = leafRef.current;
            const related = event.relatedTarget;
            if (element !== null && related instanceof Node && element.contains(related)) {
                return;
            }
            onActiveDropChange((prev) => (prev?.panelId === panel.id ? null : prev));
        },
        [onActiveDropChange, panel.id],
    );

    const handleDrop = useCallback(
        (event: DragEvent<HTMLDivElement>) => {
            const { isInternal, zone } = resolveDropZone(event);
            onActiveDropChange(null);
            if (zone === null) {
                return;
            }
            event.preventDefault();

            if (isInternal) {
                const sourcePanelId =
                    readSplitDragPayload(event.dataTransfer, SPLIT_PANEL_DRAG_MIME) ?? draggingPanelId;
                onDraggingPanelChange(null);
                if (sourcePanelId !== null && sourcePanelId !== panel.id) {
                    onDockPanel(sourcePanelId, panel.id, zone);
                }
                return;
            }

            externalDrop?.onDrop(event.dataTransfer, panel, zone);
        },
        [draggingPanelId, externalDrop, onActiveDropChange, onDockPanel, onDraggingPanelChange, panel, resolveDropZone],
    );

    const activeZone = activeDrop?.panelId === panel.id ? activeDrop.zone : null;
    const isInternalActive = draggingPanelId !== null;
    const dropLabel =
        activeZone !== null
            ? isInternalActive
                ? defaultDockLabel(activeZone, true)
                : (externalDrop?.zoneLabel?.(activeZone, panel) ?? defaultDockLabel(activeZone, false))
            : null;

    return (
        <div
            className={styles.leaf}
            data-focused={focused || undefined}
            data-split-panel-id={panel.id}
            onDragLeave={handleDragLeave}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            onFocusCapture={handleFocus}
            onPointerDownCapture={handleFocus}
            ref={leafRef}
        >
            {renderPanel(panel, {
                canClose,
                canSplitColumn,
                canSplitRow,
                close: handleClose,
                dragHandleProps,
                focus: handleFocus,
                focused,
                panelCount,
                split: handleSplit,
            })}
            {activeZone !== null && dropLabel !== null ? (
                <div aria-hidden="true" className={styles.dropOverlay} data-zone={activeZone}>
                    <span className={styles.dropHint}>{dropLabel}</span>
                </div>
            ) : null}
        </div>
    );
}

function SplitTreeNodeView<TData>({ node, ...props }: SplitTreeNodeViewProps<TData>): ReactElement {
    if (node.kind === "panel") {
        return <SplitLeafSlot key={node.id} panel={node} {...props} />;
    }
    return <SplitBranchSlot branch={node} key={node.id} {...props} />;
}
