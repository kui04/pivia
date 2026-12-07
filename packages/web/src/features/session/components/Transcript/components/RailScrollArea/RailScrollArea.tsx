import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import {
    type CSSProperties,
    type ReactElement,
    type MouseEvent as ReactMouseEvent,
    type ReactNode,
    type PointerEvent as ReactPointerEvent,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";

import { cn, normalizeWheelDelta } from "@/shared/utils";

import { useAutoScroll } from "../../useAutoScroll";
import styles from "./RailScrollArea.module.css";

const OVERFLOW_TOLERANCE_PX = 2;
const LINE_DELTA_PX = 20;

const HORIZONTAL_SCROLLBAR_STYLE: CSSProperties = {
    insetInlineStart: "var(--rail-content-indent)",
};

/** Props of {@link RailScrollArea}. */
export interface RailScrollAreaProps {
    readonly children: ReactNode;
    readonly className?: string | undefined;
    readonly contentClassName?: string | undefined;
    readonly enabled: boolean;
    readonly indent?: "body" | "trigger" | undefined;
    readonly label: string;
    readonly maxHeight?: "lg" | "md" | undefined;
    readonly streaming?: boolean | undefined;
}

interface DragSession {
    readonly pointerId: number;
    readonly startScrollTop: number;
    readonly startY: number;
}

type DragState = { readonly kind: "dragging"; readonly session: DragSession } | { readonly kind: "idle" };

const IDLE_DRAG: DragState = { kind: "idle" };

/**
 * Bounded scroll panel pairing a continuous 1px left guide rail with a fixed-length thumb that
 * slides along the rail when content overflows.
 */
export function RailScrollArea({
    children,
    className,
    contentClassName,
    enabled,
    indent = "body",
    label,
    maxHeight = "md",
    streaming = false,
}: RailScrollAreaProps): ReactElement {
    const viewportNodeRef = useRef<HTMLDivElement | null>(null);
    const railRef = useRef<HTMLDivElement | null>(null);
    const thumbRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<DragState>(IDLE_DRAG);
    const thumbFrameRef = useRef(0);

    const [mountKey, setMountKey] = useState(0);
    const [overflowing, setOverflowing] = useState(false);
    const [dragging, setDragging] = useState(false);

    const syncThumb = useCallback(() => {
        const viewport = viewportNodeRef.current;
        const rail = railRef.current;
        const thumb = thumbRef.current;
        if (!enabled || viewport === null) {
            return;
        }

        const maxScroll = viewport.scrollHeight - viewport.clientHeight;
        const isOverflowing = viewport.clientHeight > 0 && maxScroll > OVERFLOW_TOLERANCE_PX;
        setOverflowing((prev) => (prev === isOverflowing ? prev : isOverflowing));

        if (!isOverflowing || rail === null || thumb === null) {
            return;
        }

        const maxOffset = Math.max(0, rail.clientHeight - thumb.offsetHeight);
        const ratio = Math.min(1, Math.max(0, viewport.scrollTop / maxScroll));
        thumb.style.transform = `translate3d(0, ${ratio * maxOffset}px, 0)`;
    }, [enabled]);

    const scheduleThumbSync = useCallback(() => {
        if (thumbFrameRef.current !== 0) {
            return;
        }
        thumbFrameRef.current = window.requestAnimationFrame(() => {
            thumbFrameRef.current = 0;
            syncThumb();
        });
    }, [syncThumb]);

    const {
        fadeBottom,
        fadeTop,
        viewportRef: autoScrollViewportRef,
    } = useAutoScroll({
        enabled,
        onViewportChange: scheduleThumbSync,
        streaming,
    });

    const handleViewportRef = useCallback(
        (node: HTMLDivElement | null) => {
            if (viewportNodeRef.current === node) {
                return;
            }
            viewportNodeRef.current = node;
            autoScrollViewportRef(node);
            setMountKey((prev) => prev + 1);
        },
        [autoScrollViewportRef],
    );

    useEffect(() => {
        const viewport = viewportNodeRef.current;
        const rail = railRef.current;
        if (!enabled || viewport === null) {
            return;
        }

        scheduleThumbSync();
        viewport.addEventListener("scroll", syncThumb, { passive: true });

        const railResizeObserver = new ResizeObserver(() => {
            syncThumb();
        });
        if (rail !== null) {
            railResizeObserver.observe(rail);
        }

        const handleRailWheel = (event: WheelEvent) => {
            if (event.ctrlKey || event.deltaY === 0) {
                return;
            }
            const maxScroll = viewport.scrollHeight - viewport.clientHeight;
            if (maxScroll <= OVERFLOW_TOLERANCE_PX) {
                return;
            }
            const deltaPx = normalizeWheelDelta(event.deltaY, event.deltaMode, viewport.clientHeight, LINE_DELTA_PX);
            if (deltaPx === 0) {
                return;
            }
            const prevTop = viewport.scrollTop;
            if (
                (deltaPx < 0 && prevTop <= OVERFLOW_TOLERANCE_PX) ||
                (deltaPx > 0 && maxScroll - prevTop <= OVERFLOW_TOLERANCE_PX)
            ) {
                return;
            }
            const nextTop = Math.min(maxScroll, Math.max(0, prevTop + deltaPx));
            if (Math.abs(nextTop - prevTop) < 0.5) {
                return;
            }
            event.preventDefault();
            viewport.scrollTop = nextTop;
        };
        rail?.addEventListener("wheel", handleRailWheel, { passive: false });

        return () => {
            if (thumbFrameRef.current !== 0) {
                window.cancelAnimationFrame(thumbFrameRef.current);
                thumbFrameRef.current = 0;
            }
            if (dragRef.current.kind === "dragging") {
                const { pointerId } = dragRef.current.session;
                dragRef.current = IDLE_DRAG;
                if (rail !== null && rail.hasPointerCapture(pointerId)) {
                    rail.releasePointerCapture(pointerId);
                }
            }
            viewport.removeEventListener("scroll", syncThumb);
            rail?.removeEventListener("wheel", handleRailWheel);
            railResizeObserver.disconnect();
        };
    }, [enabled, mountKey, scheduleThumbSync, syncThumb]);

    const releaseDrag = useCallback((pointerId: number) => {
        if (dragRef.current.kind !== "dragging" || dragRef.current.session.pointerId !== pointerId) {
            return;
        }
        dragRef.current = IDLE_DRAG;
        setDragging(false);
        const rail = railRef.current;
        if (rail !== null && rail.hasPointerCapture(pointerId)) {
            rail.releasePointerCapture(pointerId);
        }
    }, []);

    const activeOverflow = enabled && overflowing;
    const activeDragging = enabled && dragging;

    const handleRailPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !activeOverflow) {
            return;
        }
        const viewport = viewportNodeRef.current;
        const rail = railRef.current;
        const thumb = thumbRef.current;
        if (viewport === null || rail === null || thumb === null) {
            return;
        }
        if (dragRef.current.kind === "dragging" && rail.hasPointerCapture(dragRef.current.session.pointerId)) {
            return;
        }

        const maxScroll = viewport.scrollHeight - viewport.clientHeight;
        const maxOffset = rail.clientHeight - thumb.offsetHeight;
        if (maxScroll <= 0 || maxOffset <= 0) {
            return;
        }

        const { target } = event;
        const hitThumb = target instanceof Node && thumb.contains(target);
        if (!hitThumb) {
            const railRect = rail.getBoundingClientRect();
            const clickOffset = event.clientY - railRect.top - thumb.offsetHeight / 2;
            const ratio = Math.min(1, Math.max(0, clickOffset / maxOffset));
            viewport.scrollTop = ratio * maxScroll;
        }

        dragRef.current = {
            kind: "dragging",
            session: {
                pointerId: event.pointerId,
                startScrollTop: viewport.scrollTop,
                startY: event.clientY,
            },
        };
        setDragging(true);
        try {
            rail.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic PointerEvents in automated tests have no active browser pointer id.
        }
    };

    const handleRailPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (drag.kind !== "dragging" || drag.session.pointerId !== event.pointerId) {
            return;
        }
        if ((event.buttons & 1) === 0) {
            releaseDrag(event.pointerId);
            return;
        }

        const viewport = viewportNodeRef.current;
        const rail = railRef.current;
        const thumb = thumbRef.current;
        if (viewport === null || rail === null || thumb === null) {
            return;
        }

        const maxScroll = viewport.scrollHeight - viewport.clientHeight;
        const maxOffset = rail.clientHeight - thumb.offsetHeight;
        if (maxScroll <= 0 || maxOffset <= 0) {
            return;
        }

        const deltaY = event.clientY - drag.session.startY;
        const nextScrollTop = drag.session.startScrollTop + (deltaY / maxOffset) * maxScroll;
        viewport.scrollTop = Math.min(maxScroll, Math.max(0, nextScrollTop));
        event.preventDefault();
    };

    const handleRailPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
        releaseDrag(event.pointerId);
    };

    const handleRailMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
        event.preventDefault();
    };

    return (
        <div
            className={cn(styles.root, className)}
            data-fade-bottom={fadeBottom ? "true" : undefined}
            data-fade-top={fadeTop ? "true" : undefined}
            data-indent={indent}
            data-max-height={maxHeight}
        >
            <div
                aria-hidden="true"
                className={styles.rail}
                data-dragging={activeDragging ? "true" : undefined}
                data-overflowing={activeOverflow ? "true" : undefined}
                data-slot="rail-scrollbar"
                onLostPointerCapture={handleRailPointerUp}
                onMouseDown={handleRailMouseDown}
                onPointerCancel={handleRailPointerUp}
                onPointerDown={handleRailPointerDown}
                onPointerMove={handleRailPointerMove}
                onPointerUp={handleRailPointerUp}
                ref={railRef}
            >
                <div className={styles.railLine} />
                <div className={styles.thumb} data-slot="rail-thumb" ref={thumbRef} />
            </div>

            <BaseScrollArea.Root className={styles.scroll} data-slot="scroll-area">
                <BaseScrollArea.Viewport
                    aria-label={label}
                    className={cn(styles.viewport, fadeTop && styles.fadeTop, fadeBottom && styles.fadeBottom)}
                    data-slot="scroll-area-viewport"
                    ref={handleViewportRef}
                    role="group"
                >
                    <BaseScrollArea.Content
                        className={cn(styles.content, contentClassName)}
                        data-slot="scroll-area-content"
                    >
                        {children}
                    </BaseScrollArea.Content>
                </BaseScrollArea.Viewport>
                <BaseScrollArea.Scrollbar
                    className={styles.hScrollbar}
                    data-slot="scroll-area-scrollbar"
                    orientation="horizontal"
                    style={HORIZONTAL_SCROLLBAR_STYLE}
                >
                    <BaseScrollArea.Thumb className={styles.hThumb} data-slot="scroll-area-thumb" />
                </BaseScrollArea.Scrollbar>
            </BaseScrollArea.Root>
        </div>
    );
}
