/*
 * Adapters over the browser signals that non-React code also reads.
 *
 * Each helper answers a question about the current environment at the moment it is asked, so an
 * event handler or a store can call it without render state. The React-facing counterpart for a
 * reactive media query is `hooks/useMediaQuery`. A missing API yields a plain default, which keeps
 * the Node unit project free of DOM stubs.
 */

/**
 * True when a keyboard event belongs to an active IME composition.
 *
 * WebKit clears `isComposing` before the `keydown` that commits a candidate and reports the legacy
 * `keyCode` 229 instead, so both signals are read (https://bugs.webkit.org/show_bug.cgi?id=165004).
 */
export function isImeComposition(event: KeyboardEvent): boolean {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Deliberate legacy read; see above.
    return event.isComposing || event.keyCode === 229;
}

/** `DOM_DELTA_LINE` value from the WheelEvent specification. */
const DOM_DELTA_LINE = 1;

/** `DOM_DELTA_PAGE` value from the WheelEvent specification. */
const DOM_DELTA_PAGE = 2;

/**
 * Convert a wheel delta to pixels.
 *
 * A line-based delta multiplies by `lineSize`, a page-based one by `pageSize`, and a pixel delta
 * passes through unchanged. The numeric delta modes keep this helper usable outside a browser,
 * where the `WheelEvent` constants are absent.
 *
 * @returns The delta in pixels; the sign follows the input direction.
 */
export function normalizeWheelDelta(delta: number, deltaMode: number, pageSize: number, lineSize: number): number {
    switch (deltaMode) {
        case DOM_DELTA_LINE:
            return delta * lineSize;
        case DOM_DELTA_PAGE:
            return delta * pageSize;
        default:
            return delta;
    }
}

/**
 * Report whether the user asked the system to reduce motion.
 *
 * Returns false where `matchMedia` is absent, so Node code can call it without a DOM.
 */
export function prefersReducedMotion(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
}
