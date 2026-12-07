import { type ReactElement, type Ref, useCallback, useEffect, useRef } from "react";
import {
    Group,
    type GroupProps,
    Panel,
    type PanelImperativeHandle,
    type PanelProps,
    type PanelSize,
    Separator,
    type SeparatorProps,
    usePanelRef,
} from "react-resizable-panels";

import { cn } from "@/shared/utils";

import styles from "./Resizable.module.css";

export type ResizableGroupProps = GroupProps;
export type ResizablePanelProps = PanelProps;
export type ResizableSeparatorProps = SeparatorProps;

const COLLAPSE_ANIMATION_MS = 220;

const groupCollapseAnimationCounts = new WeakMap<HTMLElement, number>();

/**
 * Coordinates a row or column of resizable {@link ResizablePanel} and {@link ResizableSeparator}
 * direct children via `react-resizable-panels`.
 */
export function ResizableGroup({ className, ...props }: ResizableGroupProps): ReactElement {
    return <Group className={cn(styles.group, className)} {...props} />;
}

/**
 * One resizable region inside a {@link ResizableGroup}.
 *
 * Defaults `overflow` to `"hidden"` so nested split groups and custom scroll containers own their
 * own scrollbars instead of triggering an outer wrapper scrollbar; callers can still override via
 * `style={{ overflow: "auto" }}`. When `collapsible` is enabled, collapse/expand transitions are
 * smoothed even during pointer drags past the collapse threshold.
 */
export function ResizablePanel({
    className,
    collapsible = false,
    elementRef,
    onResize,
    panelRef,
    style,
    ...props
}: ResizablePanelProps): ReactElement {
    const outerRef = useRef<HTMLDivElement | null>(null);
    const internalPanelRef = usePanelRef();
    const wasCollapsedRef = useRef<boolean | null>(null);
    const activeGroupRef = useRef<HTMLElement | null>(null);
    const animationTimerRef = useRef<null | number>(null);

    const assignOuterRef = useCallback(
        (node: HTMLDivElement | null) => {
            outerRef.current = node;
            assignForwardRef(elementRef, node);
        },
        [elementRef],
    );

    const assignPanelRef = useCallback(
        (handle: null | PanelImperativeHandle) => {
            internalPanelRef.current = handle;
            assignForwardRef(panelRef, handle);
        },
        [internalPanelRef, panelRef],
    );

    const releaseGroupAnimation = useCallback(() => {
        if (animationTimerRef.current !== null) {
            window.clearTimeout(animationTimerRef.current);
            animationTimerRef.current = null;
        }
        const groupEl = activeGroupRef.current;
        if (groupEl === null) {
            return;
        }
        activeGroupRef.current = null;
        const nextCount = Math.max(0, (groupCollapseAnimationCounts.get(groupEl) ?? 1) - 1);
        if (nextCount === 0) {
            groupCollapseAnimationCounts.delete(groupEl);
            groupEl.removeAttribute("data-collapse-animating");
        } else {
            groupCollapseAnimationCounts.set(groupEl, nextCount);
        }
    }, []);

    useEffect(() => releaseGroupAnimation, [releaseGroupAnimation]);

    const handleResize = useCallback(
        (panelSize: PanelSize, id: number | string | undefined, prevPanelSize: PanelSize | undefined) => {
            if (collapsible) {
                const isCollapsed = internalPanelRef.current?.isCollapsed() ?? false;
                const outerEl = outerRef.current;
                if (outerEl !== null) {
                    if (isCollapsed) {
                        outerEl.setAttribute("data-collapsed", "true");
                    } else {
                        outerEl.removeAttribute("data-collapsed");
                    }

                    if (wasCollapsedRef.current !== null && wasCollapsedRef.current !== isCollapsed) {
                        const groupEl = outerEl.parentElement;
                        if (groupEl !== null) {
                            // Ref-count sibling collapse animations so overlapping toggles do not clear the attribute early.
                            if (activeGroupRef.current !== groupEl) {
                                releaseGroupAnimation();
                                activeGroupRef.current = groupEl;
                                groupCollapseAnimationCounts.set(
                                    groupEl,
                                    (groupCollapseAnimationCounts.get(groupEl) ?? 0) + 1,
                                );
                                groupEl.setAttribute("data-collapse-animating", "true");
                            } else if (animationTimerRef.current !== null) {
                                window.clearTimeout(animationTimerRef.current);
                            }
                            animationTimerRef.current = window.setTimeout(releaseGroupAnimation, COLLAPSE_ANIMATION_MS);
                        }
                    }
                }
                wasCollapsedRef.current = isCollapsed;
            }
            onResize?.(panelSize, id, prevPanelSize);
        },
        [collapsible, internalPanelRef, onResize, releaseGroupAnimation],
    );

    return (
        <Panel
            className={cn(styles.panel, className)}
            collapsible={collapsible}
            elementRef={assignOuterRef}
            onResize={collapsible || onResize !== undefined ? handleResize : undefined}
            panelRef={assignPanelRef}
            style={{ overflow: "hidden", ...style }}
            {...props}
        />
    );
}

/**
 * Keyboard-accessible and pointer-draggable divider placed directly between two
 * {@link ResizablePanel} elements.
 */
export function ResizableSeparator({
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    children,
    className,
    ...props
}: ResizableSeparatorProps): ReactElement {
    const resolvedAriaLabel = ariaLabelledBy === undefined ? (ariaLabel ?? "Resize panels") : ariaLabel;

    return (
        <Separator
            aria-label={resolvedAriaLabel}
            aria-labelledby={ariaLabelledBy}
            className={cn(styles.separator, className)}
            {...props}
        >
            {children ?? <span aria-hidden="true" className={styles.indicator} />}
        </Separator>
    );
}

function assignForwardRef<T>(ref: Ref<T> | undefined, value: T): void {
    if (typeof ref === "function") {
        ref(value);
    } else if (ref != null) {
        ref.current = value;
    }
}
