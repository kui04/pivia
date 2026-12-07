import { flushSync } from "react-dom";

/**
 * Wrap a synchronous React state update in the View Transitions API when supported and allowed.
 *
 * Falls back to executing `update` immediately when `document.startViewTransition` is unavailable
 * or when the user prefers reduced motion.
 */
export function startViewTransition(update: () => void): void {
    const maybeDocument: Partial<Pick<Document, "startViewTransition">> | undefined =
        typeof document === "undefined" ? undefined : document;
    const prefersReducedMotion =
        typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (maybeDocument?.startViewTransition === undefined || prefersReducedMotion) {
        update();
        return;
    }

    maybeDocument.startViewTransition(() => {
        flushSync(update);
    });
}
