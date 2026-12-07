import { PopoverContent, type PopoverContentProps, ScrollArea } from "@components";
import { type ReactElement, useId, useRef } from "react";

import { cn } from "@/shared/utils";

import type { SlashCommandRow } from "../../types";

import styles from "./CommandList.module.css";

/** Props of {@link CommandList}. */
export interface CommandListProps {
    /** Positioning anchor element (the composer card) so the popup aligns to it without wrapping it in a trigger. */
    readonly anchor?: PopoverContentProps["anchor"] | undefined;
    /** Optional class name merged onto the popup surface. */
    readonly className?: string | undefined;
    /** Command id currently focused by keyboard navigation (`ArrowUp`/`ArrowDown`). */
    readonly highlightedId: string;
    /** Command id currently lit by pointer hover or keyboard focus. */
    readonly litId: string;
    /** Called when the user selects a command row. */
    readonly onChoose: (row: SlashCommandRow) => void;
    /** Called when the pointer enters a row or leaves the list (`null`). */
    readonly onPoint: (id: null | string) => void;
    /** Filtered command rows shown above the composer card. */
    readonly rows: readonly SlashCommandRow[];
}

/**
 * Floating slash command autocomplete list anchored above the composer card.
 */
export function CommandList({
    anchor,
    className,
    highlightedId,
    litId,
    onChoose,
    onPoint,
    rows,
}: CommandListProps): ReactElement {
    const listId = useId();
    const scrolledIdRef = useRef<null | string>(null);

    const scrollHighlightedIntoView = (row: SlashCommandRow, element: HTMLDivElement | null): void => {
        if (element === null) {
            return;
        }
        if (row.id === highlightedId && scrolledIdRef.current !== highlightedId) {
            scrolledIdRef.current = highlightedId;
            element.scrollIntoView({ block: "nearest" });
        }
    };

    return (
        <PopoverContent
            align="center"
            anchor={anchor}
            className={cn(styles.popup, className)}
            collisionAvoidance={{ align: "shift", side: "none" }}
            finalFocus={false}
            initialFocus={false}
            side="top"
            sideOffset={8}
        >
            <ScrollArea
                className={styles.scroll}
                contentClassName={styles.content}
                label="Commands"
                viewportClassName={styles.viewport}
                viewportTabIndex={-1}
            >
                <div
                    aria-label="Commands"
                    className={styles.listbox}
                    id={listId}
                    onMouseLeave={() => {
                        onPoint(null);
                    }}
                    role="listbox"
                    tabIndex={-1}
                >
                    {rows.map((row) => {
                        const lit = row.id === litId;
                        return (
                            // Focus stays on the composer textarea, which drives this list with the arrow keys.
                            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                            <div
                                aria-selected={lit}
                                className={styles.option}
                                data-lit={lit}
                                id={`${listId}-${row.id}`}
                                key={row.id}
                                onClick={() => {
                                    onChoose(row);
                                }}
                                onMouseMove={() => {
                                    onPoint(row.id);
                                }}
                                ref={(element) => {
                                    scrollHighlightedIntoView(row, element);
                                }}
                                role="option"
                                tabIndex={-1}
                            >
                                <span className={styles.command}>/{row.name}</span>
                                {row.argHint === undefined ? null : (
                                    <span className={styles.argHint}>{row.argHint}</span>
                                )}
                                {row.description === null ? null : (
                                    <span className={styles.description} title={row.description}>
                                        {row.description}
                                    </span>
                                )}
                            </div>
                        );
                    })}
                </div>
            </ScrollArea>
        </PopoverContent>
    );
}
