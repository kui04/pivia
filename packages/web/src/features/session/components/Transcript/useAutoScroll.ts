import { useCallback, useEffect, useRef, useState } from "react";

import { prefersReducedMotion } from "@/shared/utils";

/** Sub-pixel tolerance so DPI scaling does not trigger false overflow fades. */
const EDGE_TOLERANCE_PX = 2;

/** Quiet window closing the initial settling phase once virtualized row measurement finishes. */
const SETTLE_QUIET_MS = 100;

/** Auto-follow pin state of the viewport. */
export type BottomPin = "pinned" | "released" | "settling";

/** Imperative scroll offset adjustment required by a resolution. */
export type ScrollAction = { readonly kind: "follow"; readonly top: number } | { readonly kind: "hold" };

/** Which edges hide overflow content, and whether the bottom edge is reached. */
export interface ScrollEdges {
    readonly atBottom: boolean;
    readonly fadeBottom: boolean;
    readonly fadeTop: boolean;
}

/** Geometry sampled from a scrollable viewport. */
export interface ScrollMetrics {
    readonly clientHeight: number;
    readonly scrollHeight: number;
    readonly scrollTop: number;
}

/** Next pin state, action, and edge fades produced by {@link resolveScroll}. */
export interface ScrollResolution {
    readonly action: ScrollAction;
    readonly edges: ScrollEdges;
    readonly pin: BottomPin;
}

/** Inputs of {@link resolveScroll}. */
export interface ScrollResolutionInput {
    readonly initialBottom: boolean;
    readonly metrics: ScrollMetrics;
    readonly pin: BottomPin;
    readonly settling: boolean;
    readonly signal: ScrollSignal;
    readonly streaming: boolean;
}

/** Signal triggering a new scroll resolution pass. */
export type ScrollSignal =
    | { readonly kind: "attach" }
    | { readonly kind: "layout" }
    | { readonly kind: "scroll"; readonly previousScrollTop: number }
    | { readonly kind: "settled" }
    | { readonly kind: "stream-started" };

/** Options of {@link useAutoScroll}. */
export interface UseAutoScrollOptions {
    readonly enabled?: boolean | undefined;
    readonly initialBottom?: boolean | undefined;
    readonly onViewportChange?: (() => void) | undefined;
    readonly streaming?: boolean | undefined;
}

/** State and controls returned by {@link useAutoScroll}. */
export interface UseAutoScrollResult {
    readonly atBottom: boolean;
    readonly fadeBottom: boolean;
    readonly fadeTop: boolean;
    readonly reportMeasured: () => void;
    readonly scrollToBottom: (behavior?: ScrollBehavior) => void;
    readonly settled: boolean;
    readonly viewportRef: (node: HTMLDivElement | null) => void;
}

const HIDDEN_EDGES: ScrollEdges = {
    atBottom: true,
    fadeBottom: false,
    fadeTop: false,
};

/** Offset of the bottom edge for the given viewport geometry. */
export function bottomOffset({
    clientHeight,
    scrollHeight,
}: Pick<ScrollMetrics, "clientHeight" | "scrollHeight">): number {
    return Math.max(0, scrollHeight - clientHeight);
}

/** Derive edges at the offset actually applied by the browser when a follow write clamped. */
export function edgesAfterWrite(metrics: ScrollMetrics, resolution: ScrollResolution, achieved: number): ScrollEdges {
    if (resolution.action.kind !== "follow" || achieved === resolution.action.top) {
        return resolution.edges;
    }
    return measureScrollEdges({ ...metrics, scrollTop: achieved });
}

/** Derive top/bottom fades and bottom-pin state from viewport geometry. */
export function measureScrollEdges({ clientHeight, scrollHeight, scrollTop }: ScrollMetrics): ScrollEdges {
    if (clientHeight <= 0) {
        return HIDDEN_EDGES;
    }
    const fadeTop = scrollTop > EDGE_TOLERANCE_PX;
    const remaining = scrollHeight - (scrollTop + clientHeight);
    const fadeBottom = remaining > EDGE_TOLERANCE_PX;
    return {
        atBottom: !fadeBottom,
        fadeBottom,
        fadeTop,
    };
}

/** Pin state adopted after an explicit jump to bottom. */
export function pinAfterJump(settling: boolean): BottomPin {
    return settling ? "settling" : "pinned";
}

/** Pure state transition deciding next pin, scroll write, and visible fades. */
export function resolveScroll({
    initialBottom,
    metrics,
    pin,
    settling,
    signal,
    streaming,
}: ScrollResolutionInput): ScrollResolution {
    switch (signal.kind) {
        case "attach": {
            if (streaming) {
                return decideScroll("pinned", true, metrics);
            }
            if (initialBottom) {
                return decideScroll(settling ? "settling" : "pinned", true, metrics);
            }
            return decideScroll(measureScrollEdges(metrics).atBottom ? "pinned" : "released", false, metrics);
        }
        case "layout":
            return decideScroll(pin, pin === "settling" || (streaming && pin === "pinned"), metrics);
        case "scroll": {
            const movedUp = metrics.scrollTop < signal.previousScrollTop - EDGE_TOLERANCE_PX;
            if (measureScrollEdges(metrics).atBottom) {
                return decideScroll(pin === "settling" ? "settling" : "pinned", false, metrics);
            }
            if (movedUp) {
                return decideScroll("released", false, metrics);
            }
            return decideScroll(pin, false, metrics);
        }
        case "settled":
            return decideScroll(pin === "settling" ? "pinned" : pin, false, metrics);
        case "stream-started": {
            const follow = pin === "pinned" || pin === "settling" || measureScrollEdges(metrics).atBottom;
            return decideScroll(follow ? "pinned" : "released", follow, metrics);
        }
    }
}

/**
 * Track scroll overflow fades and keep a streaming viewport pinned to the bottom while letting the
 * reader unpin by scrolling upward.
 */
export function useAutoScroll({
    enabled = true,
    initialBottom = false,
    onViewportChange,
    streaming = false,
}: UseAutoScrollOptions = {}): UseAutoScrollResult {
    const viewportNodeRef = useRef<HTMLDivElement | null>(null);
    const [mountKey, setMountKey] = useState(0);
    const [edges, setEdges] = useState<ScrollEdges>(HIDDEN_EDGES);
    const [settled, setSettled] = useState(!initialBottom);
    const pendingInitialBottomRef = useRef(initialBottom);
    const measuredRef = useRef(false);
    const scheduleSettleRef = useRef<() => void>(() => {});

    const pinRef = useRef<BottomPin>(streaming || initialBottom ? "settling" : "released");
    const lastScrollTopRef = useRef(0);
    const wasEnabledRef = useRef(false);
    const wasStreamingRef = useRef(streaming);
    const lastNodeRef = useRef<HTMLDivElement | null>(null);
    const onViewportChangeRef = useRef(onViewportChange);

    const viewportRef = useCallback((node: HTMLDivElement | null) => {
        if (viewportNodeRef.current === node) {
            return;
        }
        viewportNodeRef.current = node;
        setMountKey((prev) => prev + 1);
    }, []);

    const commitEdges = useCallback((next: ScrollEdges) => {
        setEdges((prev) => (sameEdges(prev, next) ? prev : next));
    }, []);

    useEffect(() => {
        onViewportChangeRef.current = onViewportChange;
    }, [onViewportChange]);

    useEffect(() => {
        const node = viewportNodeRef.current;
        if (!enabled || node === null) {
            wasEnabledRef.current = false;
            wasStreamingRef.current = streaming;
            return;
        }

        const isNewNode = lastNodeRef.current !== node;
        lastNodeRef.current = node;
        const justEnabled = !wasEnabledRef.current || isNewNode;
        const justStartedStreaming = streaming && !wasStreamingRef.current;
        wasEnabledRef.current = true;
        wasStreamingRef.current = streaming;

        let settleTimer = 0;
        const finishSettling = (): void => {
            if (pendingInitialBottomRef.current) {
                pendingInitialBottomRef.current = false;
                setSettled(true);
            }
        };

        const apply = (signal: ScrollSignal): ScrollEdges => {
            const metrics = readScrollMetrics(node);
            const resolution = resolveScroll({
                initialBottom,
                metrics,
                pin: pinRef.current,
                settling: pendingInitialBottomRef.current,
                signal,
                streaming,
            });

            pinRef.current = resolution.pin;
            if (resolution.action.kind === "follow") {
                node.scrollTop = resolution.action.top;
            }
            const achieved = resolution.action.kind === "follow" ? node.scrollTop : metrics.scrollTop;
            lastScrollTopRef.current = achieved;
            const resolvedEdges = edgesAfterWrite(metrics, resolution, achieved);
            const reachedBottom =
                signal.kind === "layout" && resolution.action.kind === "follow" && resolvedEdges.atBottom;
            if (reachedBottom || (signal.kind === "scroll" && resolution.pin === "released")) {
                finishSettling();
            }
            scheduleSettleRef.current();
            return resolvedEdges;
        };

        const publish = (next: ScrollEdges): void => {
            commitEdges(next);
            onViewportChangeRef.current?.();
        };

        const scheduleSettle = (): void => {
            if (settleTimer !== 0) {
                window.clearTimeout(settleTimer);
                settleTimer = 0;
            }
            if (!pendingInitialBottomRef.current || !measuredRef.current) {
                return;
            }
            settleTimer = window.setTimeout(() => {
                settleTimer = 0;
                finishSettling();
                if (pinRef.current === "settling") {
                    publish(apply({ kind: "settled" }));
                }
            }, SETTLE_QUIET_MS);
        };
        scheduleSettleRef.current = scheduleSettle;

        let frame = 0;
        const publishLater = (next: ScrollEdges): void => {
            frame = window.requestAnimationFrame(() => {
                frame = 0;
                publish(next);
            });
        };

        if (justEnabled) {
            publishLater(apply({ kind: "attach" }));
        } else if (justStartedStreaming) {
            publishLater(apply({ kind: "stream-started" }));
        }

        const handleScroll = (): void => {
            commitEdges(apply({ kind: "scroll", previousScrollTop: lastScrollTopRef.current }));
        };
        node.addEventListener("scroll", handleScroll, { passive: true });

        const resizeObserver = new ResizeObserver(() => {
            publish(apply({ kind: "layout" }));
        });
        resizeObserver.observe(node);

        let content: Element | null = null;
        const observeContent = (): void => {
            const next = node.firstElementChild;
            if (next === content) {
                return;
            }
            if (content !== null) {
                resizeObserver.unobserve(content);
            }
            content = next;
            if (content !== null) {
                resizeObserver.observe(content);
            }
        };
        observeContent();

        const structureObserver = new MutationObserver(() => {
            observeContent();
        });
        structureObserver.observe(node, { childList: true });

        return () => {
            if (frame !== 0) {
                window.cancelAnimationFrame(frame);
            }
            if (settleTimer !== 0) {
                window.clearTimeout(settleTimer);
            }
            scheduleSettleRef.current = () => {};
            node.removeEventListener("scroll", handleScroll);
            resizeObserver.disconnect();
            structureObserver.disconnect();
        };
    }, [commitEdges, enabled, initialBottom, mountKey, streaming]);

    const reportMeasured = useCallback(() => {
        measuredRef.current = true;
        scheduleSettleRef.current();
    }, []);

    const scrollToBottom = useCallback(
        (behavior: ScrollBehavior = "smooth") => {
            const node = viewportNodeRef.current;
            if (node === null) {
                return;
            }

            pinRef.current = pinAfterJump(pendingInitialBottomRef.current);
            if (pinRef.current === "settling") {
                scheduleSettleRef.current();
            }
            const metrics = readScrollMetrics(node);
            const top = bottomOffset(metrics);
            const resolvedBehavior: ScrollBehavior = prefersReducedMotion() ? "auto" : behavior;

            if (resolvedBehavior === "auto" || typeof node.scrollTo !== "function") {
                node.scrollTop = top;
                const achieved = node.scrollTop;
                lastScrollTopRef.current = achieved;
                commitEdges(measureScrollEdges({ ...metrics, scrollTop: achieved }));
                return;
            }

            lastScrollTopRef.current = metrics.scrollTop;
            node.scrollTo({ behavior: resolvedBehavior, top });
        },
        [commitEdges],
    );

    return {
        atBottom: enabled ? edges.atBottom : true,
        fadeBottom: enabled ? edges.fadeBottom : false,
        fadeTop: enabled ? edges.fadeTop : false,
        reportMeasured,
        scrollToBottom,
        settled,
        viewportRef,
    };
}

function decideScroll(pin: BottomPin, follow: boolean, metrics: ScrollMetrics): ScrollResolution {
    if (!follow) {
        return { action: { kind: "hold" }, edges: measureScrollEdges(metrics), pin };
    }
    const top = bottomOffset(metrics);
    return {
        action: { kind: "follow", top },
        edges: measureScrollEdges({ ...metrics, scrollTop: top }),
        pin,
    };
}

function readScrollMetrics(node: HTMLElement): ScrollMetrics {
    return {
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
        scrollTop: node.scrollTop,
    };
}

function sameEdges(a: ScrollEdges, b: ScrollEdges): boolean {
    return a.fadeTop === b.fadeTop && a.fadeBottom === b.fadeBottom && a.atBottom === b.atBottom;
}
