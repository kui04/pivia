import type { ReactElement, ReactNode } from "react";

import { Children, isValidElement } from "react";

/** A fenced code block read out of react-markdown's `pre > code` output. */
export type MarkdownFence = {
    /** CRLF is normalized and the newline before the closing fence is removed. */
    readonly code: string;
    /** The fence info word without its `language-` prefix; undefined for a plain fence. */
    readonly language: string | undefined;
};

/** An image that can open in the viewer. */
export type MarkdownImage = {
    readonly alt: string;
    readonly src: string;
    readonly title: string | undefined;
};

/**
 * What an image element from react-markdown should render.
 *
 * `none` is an image without a source or an alt text; `alt-text` keeps the words
 * when react-markdown emptied an unsafe source.
 */
export type MarkdownImageOutcome =
    | { readonly image: MarkdownImage; readonly kind: "image" }
    | { readonly kind: "alt-text"; readonly text: string }
    | { readonly kind: "none" };

const LANGUAGE_CLASS = /(?:^|\s)language-(\S+)/;

/**
 * Flattens rendered children to plain text.
 *
 * `skip` drops an element that carries no readable text, such as a task checkbox
 * whose state is announced separately.
 */
export function flattenText(value: ReactNode, skip?: (element: ReactElement) => boolean): string {
    if (typeof value === "string" || typeof value === "number") {
        return String(value);
    }
    if (Array.isArray(value)) {
        return value.map((child: ReactNode) => flattenText(child, skip)).join("");
    }
    if (isValidElement<{ children?: ReactNode }>(value)) {
        if (skip !== undefined && skip(value)) {
            return "";
        }
        return flattenText(value.props.children, skip);
    }
    return "";
}

/** Reads a fence from the children of a `pre` renderer. Never throws. */
export function parseMarkdownFence(children: ReactNode): MarkdownFence {
    const element = Children.toArray(children).find((child) =>
        isValidElement<{ children?: ReactNode; className?: string }>(child),
    );
    const language = LANGUAGE_CLASS.exec(element?.props.className ?? "")?.[1];
    const text = flattenText(element === undefined ? children : element.props.children);

    // The code element's text ends with the newline before the closing fence; dropping
    // that one newline keeps the block from showing a trailing empty row, while a blank
    // line the author wrote survives.
    return {
        code: text.replace(/\r\n/g, "\n").replace(/\n$/, ""),
        language,
    };
}

/** Classifies an `img` renderer's props into the image to render. */
export function parseMarkdownImage(props: {
    readonly alt?: string | undefined;
    readonly src?: string | undefined;
    readonly title?: string | undefined;
}): MarkdownImageOutcome {
    const alt = props.alt ?? "";

    // react-markdown empties a URL with an unsafe scheme. An empty src would make the
    // browser request the document itself, so keep the alt text.
    if (props.src === undefined || props.src === "") {
        return alt === "" ? { kind: "none" } : { kind: "alt-text", text: alt };
    }

    return { image: { alt, src: props.src, title: props.title }, kind: "image" };
}
