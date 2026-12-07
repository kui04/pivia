import type { SessionUiState, SessionUiWidget } from "@pivia/protocol";

import {
    Icon,
    IconButton,
    Popover,
    PopoverContent,
    PopoverTitle,
    PopoverTrigger,
    ScrollArea,
    VisuallyHidden,
} from "@components";
import { ChevronUp, Layers, Pin, PinOff } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";

import { cn, stripAnsi } from "@/shared/utils";

import styles from "./ExtensionUiChrome.module.css";

/** Largest widget body the popover renders; the rest is replaced by a truncation note. */
const MAX_WIDGET_LINES = 10;

/** Props of the stacked extension card tucked behind the composer's top edge. */
export interface ExtensionUiChromeProps {
    readonly className?: string | undefined;
    readonly uiState: SessionUiState;
}

interface CleanStatus {
    readonly key: string;
    readonly text: string;
}

/**
 * Stacked extension card tucked behind the composer's top edge.
 *
 * Defaults to a minimal top rim so live status updates never cause layout shift, sliding upward on
 * rim hover, keyboard focus, or tap, and can be pinned open with the trailing pin button.
 */
export function ExtensionUiChrome({ className, uiState }: ExtensionUiChromeProps): null | ReactElement {
    const [tappedOpen, setTappedOpen] = useState(false);
    const [locked, setLocked] = useState(false);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const chromeRef = useRef<HTMLDivElement>(null);

    const statuses: readonly CleanStatus[] = uiState.statuses
        .map((status) => ({ key: status.key, text: sanitizeSingleLine(status.text) }))
        .filter((status) => status.text.length > 0)
        .sort((first, second) => first.key.localeCompare(second.key));

    const orderedWidgets = orderWidgets(uiState.widgets);
    const empty = statuses.length === 0 && orderedWidgets.length === 0;

    if (empty && (tappedOpen || locked || popoverOpen)) {
        setTappedOpen(false);
        setLocked(false);
        setPopoverOpen(false);
    }

    useEffect(() => {
        if (!tappedOpen) {
            return undefined;
        }
        const handlePointerDown = (event: PointerEvent): void => {
            if (
                event.target instanceof Node &&
                chromeRef.current !== null &&
                !chromeRef.current.contains(event.target)
            ) {
                setTappedOpen(false);
            }
        };
        document.addEventListener("pointerdown", handlePointerDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown);
        };
    }, [tappedOpen]);

    if (empty) {
        return null;
    }

    const previewLine = findPreviewLine(orderedWidgets);
    const widgetLabel =
        previewLine !== ""
            ? previewLine
            : `${String(orderedWidgets.length)} ${orderedWidgets.length === 1 ? "widget" : "widgets"}`;
    const expanded = locked || tappedOpen || popoverOpen;

    return (
        <div className={cn(styles.chrome, className)} data-expanded={expanded ? "true" : undefined} ref={chromeRef}>
            <button
                aria-expanded={expanded}
                aria-label="Extension status and widgets"
                className={styles.peekHandle}
                onClick={() => {
                    if (!locked) {
                        setTappedOpen((open) => !open);
                    }
                }}
                type="button"
            />
            <div className={styles.contentRow}>
                {statuses.length === 0 ? null : (
                    <div className={styles.statusList}>
                        {statuses.map((status) => (
                            <span className={styles.statusSegment} key={status.key} title={status.text}>
                                {status.text}
                            </span>
                        ))}
                    </div>
                )}
                {orderedWidgets.length === 0 ? null : (
                    <Popover onOpenChange={setPopoverOpen} open={popoverOpen}>
                        <PopoverTrigger className={styles.widgetTrigger} type="button">
                            <Icon size="sm">
                                <Layers />
                            </Icon>
                            <span className={styles.widgetLabel}>{widgetLabel}</span>
                            {orderedWidgets.length > 1 ? (
                                <span className={styles.widgetCount}>+{orderedWidgets.length - 1}</span>
                            ) : null}
                            <Icon className={styles.chevron} size="sm">
                                <ChevronUp />
                            </Icon>
                        </PopoverTrigger>
                        <PopoverContent
                            align={statuses.length === 0 ? "start" : "end"}
                            className={styles.popup}
                            collisionAvoidance={{ align: "shift", side: "none" }}
                            side="top"
                            sideOffset={8}
                        >
                            <VisuallyHidden>
                                <PopoverTitle>Extension widgets</PopoverTitle>
                            </VisuallyHidden>
                            <ScrollArea
                                className={styles.scroll}
                                contentClassName={styles.content}
                                label="Extension widgets"
                                viewportClassName={styles.viewport}
                                viewportTabIndex={-1}
                            >
                                <div className={styles.widgetList}>
                                    {orderedWidgets.map((widget) => (
                                        <WidgetLines key={widget.key} lines={widget.lines} />
                                    ))}
                                </div>
                            </ScrollArea>
                        </PopoverContent>
                    </Popover>
                )}
                <IconButton
                    aria-pressed={locked}
                    className={styles.pinButton}
                    label={locked ? "Unpin extension bar" : "Pin extension bar"}
                    onClick={() => {
                        setLocked((prev) => {
                            const next = !prev;
                            if (!next) {
                                setTappedOpen(false);
                            }
                            return next;
                        });
                    }}
                    radius="full"
                    size="sm"
                    type="button"
                >
                    {locked ? <PinOff strokeWidth={1.75} /> : <Pin strokeWidth={1.75} />}
                </IconButton>
            </div>
        </div>
    );
}

function findPreviewLine(widgets: readonly SessionUiWidget[]): string {
    for (const widget of widgets) {
        for (const line of widget.lines) {
            const cleaned = sanitizeSingleLine(line);
            if (cleaned !== "") {
                return cleaned;
            }
        }
    }
    return "";
}

function orderWidgets(widgets: readonly SessionUiWidget[]): readonly SessionUiWidget[] {
    const nonEmpty = widgets.filter((widget) => widget.lines.length > 0);
    return [
        ...nonEmpty.filter((widget) => widget.placement === "aboveEditor"),
        ...nonEmpty.filter((widget) => widget.placement === "belowEditor"),
    ];
}

/** Strip terminal ANSI escapes and collapse control whitespace so segments stay single-line. */
function sanitizeSingleLine(raw: string): string {
    return stripAnsi(raw)
        .replace(/[\r\n\t]/g, " ")
        .replace(/ +/g, " ")
        .trim();
}

function WidgetLines({ lines }: { readonly lines: readonly string[] }): ReactElement {
    const visible = lines.slice(0, MAX_WIDGET_LINES);
    const truncated = lines.length > MAX_WIDGET_LINES;

    return (
        <div className={styles.widgetSection}>
            {visible.map((line, index) => {
                const cleaned = stripAnsi(line);
                return (
                    <p className={styles.widgetLine} key={`${String(index)}-${cleaned}`}>
                        {cleaned}
                    </p>
                );
            })}
            {truncated ? <p className={styles.truncated}>... (widget truncated)</p> : null}
        </div>
    );
}
