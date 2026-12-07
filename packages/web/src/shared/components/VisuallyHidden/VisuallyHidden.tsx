import type { HTMLAttributes, ReactElement } from "react";

import { cn } from "@/shared/utils";

import styles from "./VisuallyHidden.module.css";

const ELEMENT_BY_TAG = {
    div: "div",
    p: "p",
    span: "span",
} as const;

/** Props of {@link VisuallyHidden}. */
export type VisuallyHiddenProps = {
    /** Element to render; defaults to `span`. */
    as?: undefined | VisuallyHiddenTag;
} & HTMLAttributes<HTMLElement>;

/** Element the hidden text renders as; `span` keeps inline flow. */
export type VisuallyHiddenTag = keyof typeof ELEMENT_BY_TAG;

/**
 * Hides text from sight while keeping it in the accessibility tree.
 *
 * Use it for status announcements and for names that need extra context. Never hide
 * content that must stay reachable by keyboard focus.
 */
export function VisuallyHidden({ as = "span", className, ...props }: VisuallyHiddenProps): ReactElement {
    const Element = ELEMENT_BY_TAG[as];
    return <Element {...props} className={cn(styles.root, className)} />;
}
