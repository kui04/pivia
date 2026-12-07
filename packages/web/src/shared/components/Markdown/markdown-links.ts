/** A fragment URL, proven to start with `#`. */
export type FragmentHref = `#${string}`;

/**
 * What a link from react-markdown should do.
 *
 * `text` covers a URL that react-markdown emptied because its scheme is unsafe.
 */
export type MarkdownLinkTarget =
    | { readonly href: FragmentHref; readonly kind: "fragment" }
    | { readonly href: string; readonly kind: "external" }
    | { readonly kind: "text" };

/** Native controls and links already join the tab order. */
const NATIVELY_FOCUSABLE =
    'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"])';

/** Classifies the URL that the link renderer received. */
export function classifyMarkdownLink(href: string | undefined): MarkdownLinkTarget {
    if (href === undefined || href === "") {
        return { kind: "text" };
    }
    if (isFragmentHref(href)) {
        return { href, kind: "fragment" };
    }
    return { href, kind: "external" };
}

/**
 * Moves to a fragment target inside the message without writing the fragment to
 * the URL. A malformed or missing id does nothing.
 */
export async function focusFragmentTarget(href: FragmentHref): Promise<void> {
    const target = fragmentTarget(href);
    if (target === null) {
        return;
    }

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scroll: unknown = target.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "start",
    });

    // `scrollIntoView` returns a promise in browsers that implement scroll promises
    // (CSSOM View). The lib type is `void`, so check the value instead of casting.
    if (scroll instanceof Promise) {
        await scroll;
    }

    // The browser hands the sequential focus starting point to a fragment target, so
    // cancelling the default action has to repeat that step. A target that is not
    // already focusable becomes programmatically focusable; a native link or control
    // keeps its existing tab stop.
    if (!target.hasAttribute("tabindex") && !target.matches(NATIVELY_FOCUSABLE)) {
        target.tabIndex = -1;
    }
    target.focus({ preventScroll: true });
}

/** The element a fragment names, or null when the id is absent or malformed. */
function fragmentTarget(href: FragmentHref): HTMLElement | null {
    try {
        return document.getElementById(decodeURIComponent(href.slice(1)));
    } catch {
        // A stray `%` in a model-written anchor is not an id.
        return null;
    }
}

/** Proves the `#` prefix so the fragment path only receives a fragment URL. */
function isFragmentHref(href: string): href is FragmentHref {
    return href.startsWith("#");
}
