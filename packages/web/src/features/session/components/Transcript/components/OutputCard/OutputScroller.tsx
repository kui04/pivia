import type { ReactElement, ReactNode } from "react";

import { ScrollArea } from "@components";

import { cn } from "@/shared/utils";

import styles from "./OutputScroller.module.css";

/** Props of {@link OutputScroller}. */
export interface OutputScrollerProps {
    readonly before?: ReactNode | undefined;
    readonly children?: ReactNode | undefined;
    readonly fadeBottom: boolean;
    readonly fadeTop: boolean;
    readonly label: string;
    readonly overlayToolbar?: boolean | undefined;
    readonly placeholder?: string | undefined;
    readonly text: string;
    readonly viewportRef: (node: HTMLDivElement | null) => void;
    readonly wrapped: boolean;
}

/** Bounded scrollable monospace surface shared by tool results and bash command cards. */
export function OutputScroller({
    before,
    children,
    fadeBottom,
    fadeTop,
    label,
    overlayToolbar = false,
    placeholder,
    text,
    viewportRef,
    wrapped,
}: OutputScrollerProps): ReactElement {
    return (
        <ScrollArea
            className={styles.scroll}
            contentClassName={cn(
                styles.content,
                overlayToolbar && styles.contentOverlayToolbar,
                wrapped && styles.contentWrapped,
            )}
            label={label}
            viewportClassName={cn(styles.viewport, fadeTop && styles.fadeTop, fadeBottom && styles.fadeBottom)}
            viewportRef={viewportRef}
        >
            {before}
            {text !== "" ? (
                <pre className={styles.output} data-wrapped={wrapped ? "true" : undefined}>
                    {text}
                </pre>
            ) : placeholder !== undefined ? (
                <p className={styles.empty}>{placeholder}</p>
            ) : null}
            {children}
        </ScrollArea>
    );
}
