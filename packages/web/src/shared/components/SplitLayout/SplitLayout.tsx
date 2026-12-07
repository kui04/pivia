import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/shared/utils";

import styles from "./SplitLayout.module.css";
import { type SplitExternalDropConfig, type SplitPanelRenderMeta, SplitTree } from "./SplitTree";
import {
    closeLayoutPanel,
    dockLayoutPanel,
    focusLayoutPanel,
    listLayoutPanels,
    MAX_SPLIT_PANELS,
    normalizeMaxPanels,
    type SplitAxis,
    type SplitDockZone,
    splitLayoutPanel,
    type SplitLayoutState,
    type SplitPanelNode,
    type SplitPlacement,
} from "./tree";

export interface SplitLayoutProps<TData> {
    readonly className?: string | undefined;
    /** Initial split tree state when uncontrolled. */
    readonly defaultLayout?: SplitLayoutState<TData> | undefined;
    /** Optional external drag-and-drop docking configuration. */
    readonly externalDrop?: SplitExternalDropConfig<TData> | undefined;
    /** Controlled split tree state. */
    readonly layout?: SplitLayoutState<TData> | undefined;
    /** Maximum leaf panels permitted when splitting; defaults to `8`. */
    readonly maxPanels?: number | undefined;
    /** Minimum leaf panel height (px) enforced when splitting or resizing vertically; defaults to `180`. */
    readonly minPanelHeightPx?: number | undefined;
    /** Minimum leaf panel width (px) enforced when splitting or resizing horizontally; defaults to `240`. */
    readonly minPanelWidthPx?: number | undefined;
    /** Called whenever the split tree changes. */
    readonly onLayoutChange?: ((nextLayout: SplitLayoutState<TData>) => void) | undefined;
    /** Render callback for every leaf panel inside the split container. */
    readonly renderPanel: (panel: SplitPanelNode<TData>, meta: SplitPanelRenderMeta<TData>) => ReactElement;
}

const DEFAULT_MIN_PANEL_WIDTH_PX = 240;
const DEFAULT_MIN_PANEL_HEIGHT_PX = 180;

/**
 * Generic multi-panel split container powered by `react-resizable-panels`.
 *
 * Hosts an arbitrary recursive tree of resizable panels with enforced minimum dimensions, focus
 * tracking, horizontal/vertical splitting, closing, and five-zone drag-and-drop docking. Outer
 * fixed regions such as sidebars or toolbars belong to the parent layout.
 */
export function SplitLayout<TData>({
    className,
    defaultLayout,
    externalDrop,
    layout: controlledLayout,
    maxPanels = MAX_SPLIT_PANELS,
    minPanelHeightPx = DEFAULT_MIN_PANEL_HEIGHT_PX,
    minPanelWidthPx = DEFAULT_MIN_PANEL_WIDTH_PX,
    onLayoutChange,
    renderPanel,
}: SplitLayoutProps<TData>): ReactElement {
    const resolvedMaxPanels = normalizeMaxPanels(maxPanels);

    const [uncontrolledLayout, setUncontrolledLayout] = useState<null | SplitLayoutState<TData>>(
        () => defaultLayout ?? controlledLayout ?? null,
    );

    const isLayoutControlled = controlledLayout !== undefined;
    const activeLayout = isLayoutControlled ? controlledLayout : uncontrolledLayout;
    const layoutRef = useRef<null | SplitLayoutState<TData>>(activeLayout);
    useEffect(() => {
        layoutRef.current = activeLayout;
    }, [activeLayout]);

    const commitLayout = useCallback(
        (nextLayout: SplitLayoutState<TData>) => {
            if (nextLayout === layoutRef.current) {
                return;
            }
            // Update eagerly so back-to-back synchronous actions in the same tick see the latest tree.
            layoutRef.current = nextLayout;
            if (!isLayoutControlled) {
                setUncontrolledLayout(nextLayout);
            }
            onLayoutChange?.(nextLayout);
        },
        [isLayoutControlled, onLayoutChange],
    );

    const [draggingPanelId, setDraggingPanelId] = useState<null | string>(null);

    const panelCount = useMemo(
        () => (activeLayout === null ? 0 : listLayoutPanels(activeLayout.root).length),
        [activeLayout],
    );

    const handleClosePanel = useCallback(
        (panelId: string) => {
            if (layoutRef.current === null) {
                return;
            }
            commitLayout(closeLayoutPanel(layoutRef.current, panelId));
        },
        [commitLayout],
    );

    const handleDockPanel = useCallback(
        (sourcePanelId: string, targetPanelId: string, zone: SplitDockZone) => {
            if (layoutRef.current === null) {
                return;
            }
            commitLayout(dockLayoutPanel(layoutRef.current, sourcePanelId, targetPanelId, zone));
        },
        [commitLayout],
    );

    const handleFocusPanel = useCallback(
        (panelId: string) => {
            if (layoutRef.current === null) {
                return;
            }
            commitLayout(focusLayoutPanel(layoutRef.current, panelId));
        },
        [commitLayout],
    );

    const handleSplitPanel = useCallback(
        (panelId: string, axis: SplitAxis, newData: TData, placement?: SplitPlacement) => {
            if (layoutRef.current === null) {
                return;
            }
            commitLayout(
                splitLayoutPanel(layoutRef.current, panelId, axis, newData, {
                    maxPanels: resolvedMaxPanels,
                    placement,
                }),
            );
        },
        [commitLayout, resolvedMaxPanels],
    );

    if (activeLayout === null) {
        throw new Error("SplitLayout requires either `layout` or `defaultLayout`.");
    }

    return (
        <div className={cn(styles.root, className)} data-dragging={draggingPanelId !== null || undefined}>
            <SplitTree
                draggingPanelId={draggingPanelId}
                externalDrop={externalDrop}
                focusedPanelId={activeLayout.focusedPanelId}
                maxPanels={resolvedMaxPanels}
                minPanelHeightPx={minPanelHeightPx}
                minPanelWidthPx={minPanelWidthPx}
                onClosePanel={handleClosePanel}
                onDockPanel={handleDockPanel}
                onDraggingPanelChange={setDraggingPanelId}
                onFocusPanel={handleFocusPanel}
                onSplitPanel={handleSplitPanel}
                panelCount={panelCount}
                renderPanel={renderPanel}
                root={activeLayout.root}
            />
        </div>
    );
}
