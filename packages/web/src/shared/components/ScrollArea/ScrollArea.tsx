import type { CSSProperties, ReactNode, Ref } from "react";

import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";

import { cn } from "@/shared/utils";

import styles from "./ScrollArea.module.css";

export type ScrollAreaProps = {
    children: ReactNode;
    /** Class on the root, which the caller sizes. */
    className?: string | undefined;
    contentClassName?: string | undefined;
    /** Accessible name; ignored when `labelledBy` names another element, or omitted when unlabelled inside another widget. */
    label?: string | undefined;
    /** ID of the element that names the scroll region. */
    labelledBy?: string | undefined;
    /**
     * Exposes the viewport as a landmark region.
     *
     * Only page-level scrollers a reader navigates by should opt in. An inner scroller stays a
     * named group, because a transcript can hold repeated commands or notes whose region names
     * would collide under the landmark rule.
     */
    landmark?: boolean | undefined;
    style?: CSSProperties | undefined;
    viewportClassName?: string | undefined;
    /** The scrollable element, for reading, changing or observing the scroll position. */
    viewportRef?: Ref<HTMLDivElement> | undefined;
    /**
     * Overrides the viewport's tab index. Pass `-1` when a surrounding popup already owns the
     * keyboard entry point, such as a menu whose arrow keys move the highlight.
     */
    viewportTabIndex?: number | undefined;
};

/**
 * A scroll container with thin overlay scrollbars. The horizontal bar stays
 * visible while the content overflows sideways; the vertical bar fades in when
 * the pointer enters or the user scrolls, then fades out after the pointer
 * leaves and scrolling stops. Native scrollbars are hidden, so the bars never
 * reserve layout space and the content width does not change when a bar appears.
 *
 * The bars cover the last 6px of the viewport; leave padding at the right and
 * bottom edges when content there is interactive. On devices without hover,
 * the vertical bar stays visible while scrollable and keeps a wider invisible
 * hit area, because there is no hover to reveal it; the visible thickness does
 * not change.
 *
 * The root has no fixed height. The caller must give it a definite height;
 * otherwise it grows with its content and the viewport never scrolls vertically.
 *
 * The viewport stays keyboard-scrollable but draws no focus ring. The moving scroll position
 * is the feedback; a ring around the whole container would add a second visible focus target
 * beside the content.
 */
export function ScrollArea({
    children,
    className,
    contentClassName,
    label,
    labelledBy,
    landmark = false,
    style,
    viewportClassName,
    viewportRef,
    viewportTabIndex,
}: ScrollAreaProps) {
    return (
        <BaseScrollArea.Root className={cn(styles.root, className)} data-slot="scroll-area" style={style}>
            <BaseScrollArea.Viewport
                aria-label={labelledBy === undefined && label !== undefined && label !== "" ? label : undefined}
                aria-labelledby={labelledBy}
                className={cn(styles.viewport, viewportClassName)}
                data-slot="scroll-area-viewport"
                ref={viewportRef}
                role={landmark ? "region" : "group"}
                {...(viewportTabIndex === undefined ? {} : { tabIndex: viewportTabIndex })}
            >
                <BaseScrollArea.Content className={contentClassName} data-slot="scroll-area-content">
                    {children}
                </BaseScrollArea.Content>
            </BaseScrollArea.Viewport>
            <BaseScrollArea.Scrollbar
                className={styles.scrollbar}
                data-slot="scroll-area-scrollbar"
                orientation="vertical"
            >
                <BaseScrollArea.Thumb className={styles.thumb} data-slot="scroll-area-thumb" />
            </BaseScrollArea.Scrollbar>
            <BaseScrollArea.Scrollbar
                className={styles.scrollbar}
                data-slot="scroll-area-scrollbar"
                orientation="horizontal"
            >
                <BaseScrollArea.Thumb className={styles.thumb} data-slot="scroll-area-thumb" />
            </BaseScrollArea.Scrollbar>
            <BaseScrollArea.Corner className={styles.corner} data-slot="scroll-area-corner" />
        </BaseScrollArea.Root>
    );
}
