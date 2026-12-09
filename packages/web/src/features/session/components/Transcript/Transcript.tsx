import { Button, Icon, ScrollArea } from "@components";
import { ArrowDown } from "lucide-react";
import {
    type FocusEvent,
    memo,
    type ReactElement,
    type RefObject,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Virtualizer } from "virtua";

import { cn } from "@/shared/utils";

import type { TranscriptItem, TranscriptTurnItem } from "../../model";
import type { SessionActivityNotice, SessionLiveActivity } from "../../store";

import { type CollapsedRows, orphansCollapsedRows, removeMissingRows, rowShape, type RowShape } from "./collapsed-rows";
import {
    BashExecutionBlock,
    CustomMessageBlock,
    Notice,
    type QueuedEntry,
    SkillInvocationBlock,
    SystemNote,
    TranscriptQueue,
    TurnGroup,
    UserMessage,
    WorkingIndicator,
} from "./components";
import styles from "./Transcript.module.css";
import { useActivityLabel } from "./useActivityLabel";
import { useAutoScroll } from "./useAutoScroll";

/** Props of {@link Transcript}. */
export interface TranscriptProps {
    readonly activityNotice?: null | SessionActivityNotice | undefined;
    readonly className?: string | undefined;
    readonly clearingQueue?: boolean | undefined;
    readonly droppedLeadingEntries?: boolean | undefined;
    readonly edgeFade?: boolean | undefined;
    readonly items: readonly TranscriptItem[];
    readonly label?: string | undefined;
    readonly labelledBy?: string | undefined;
    readonly liveActivity?: SessionLiveActivity | undefined;
    readonly onClearQueue?: (() => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly queuedEntries?: readonly QueuedEntry[] | undefined;
}

interface TranscriptListProps {
    readonly activityLabel: null | string;
    readonly atBottom: boolean;
    readonly collapsedRowIds: CollapsedRows;
    readonly droppedLeadingEntries: boolean;
    readonly onMeasured: () => void;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly onRowOpenChange: (rowId: string, open: boolean) => void;
    readonly rows: readonly TranscriptItem[];
    readonly scrollRef: RefObject<HTMLDivElement | null>;
    readonly streamingTurnId: null | string;
}

interface TranscriptRowContext {
    readonly activityLabel: null | string;
    readonly collapsedRowIds: CollapsedRows;
    readonly onOpenLink: ((href: string) => void) | undefined;
    readonly onRowOpenChange: (rowId: string, open: boolean) => void;
    readonly streamingTurnId: null | string;
}

const EMPTY_COLLAPSED_ROWS: CollapsedRows = new Set();
const EMPTY_PINNED_INDEXES: readonly number[] = [];

const TurnRow = memo(function TurnRowInner({
    activityLabel,
    onOpenLink,
    onRowOpenChange,
    open,
    turn,
}: {
    readonly activityLabel: string | undefined;
    readonly onOpenLink: ((href: string) => void) | undefined;
    readonly onRowOpenChange: (rowId: string, open: boolean) => void;
    readonly open: boolean;
    readonly turn: TranscriptTurnItem;
}): ReactElement {
    const handleOpenChange = useCallback(
        (nextOpen: boolean) => onRowOpenChange(turn.id, nextOpen),
        [onRowOpenChange, turn.id],
    );

    return (
        <TurnGroup
            activityLabel={activityLabel}
            onOpenChange={handleOpenChange}
            onOpenLink={onOpenLink}
            open={open}
            turn={turn}
        />
    );
});

function pinnedStreamingIndexes(rows: readonly TranscriptItem[], streamingTurnId: null | string): readonly number[] {
    if (streamingTurnId === null) {
        return EMPTY_PINNED_INDEXES;
    }
    const index = rows.findIndex((row) => row.id === streamingTurnId);
    return index === -1 ? EMPTY_PINNED_INDEXES : [index];
}

function renderTranscriptRow(item: TranscriptItem, context: TranscriptRowContext): ReactElement {
    switch (item.kind) {
        case "bash":
            return <BashExecutionBlock item={item} />;
        case "custom":
            return <CustomMessageBlock item={item} onOpenLink={context.onOpenLink} />;
        case "note":
            return <SystemNote item={item} onOpenLink={context.onOpenLink} />;
        case "notice":
            return <Notice className={styles.inlineNotice}>{item.text}</Notice>;
        case "skill":
            return <SkillInvocationBlock item={item} onOpenLink={context.onOpenLink} />;
        case "turn": {
            const turnActivityLabel =
                item.id === context.streamingTurnId ? (context.activityLabel ?? undefined) : undefined;
            return (
                <TurnRow
                    activityLabel={turnActivityLabel}
                    onOpenLink={context.onOpenLink}
                    onRowOpenChange={context.onRowOpenChange}
                    open={!context.collapsedRowIds.has(item.id)}
                    turn={item}
                />
            );
        }
        case "user":
            return <UserMessage item={item} />;
    }
}

/**
 * Scrollable virtualized conversation transcript with edge fades, bottom auto-follow,
 * and a floating `To bottom` jump button when the reader scrolls up.
 */
function TranscriptInner({
    activityNotice = null,
    className,
    clearingQueue = false,
    droppedLeadingEntries = false,
    edgeFade = true,
    items,
    label = "Transcript",
    labelledBy,
    liveActivity,
    onClearQueue,
    onOpenLink,
    queuedEntries,
}: TranscriptProps): ReactElement {
    const viewportNodeRef = useRef<HTMLDivElement | null>(null);
    const [collapsedRowIds, setCollapsedRowIds] = useState<CollapsedRows>(EMPTY_COLLAPSED_ROWS);
    const activityLabel = useActivityLabel(liveActivity ?? { kind: "idle" });
    const rowShapeRef = useRef<RowShape>(rowShape(items));

    useEffect(() => {
        const nextShape = rowShape(items);
        if (!orphansCollapsedRows(rowShapeRef.current, nextShape)) {
            rowShapeRef.current = nextShape;
            return;
        }
        rowShapeRef.current = nextShape;
        setCollapsedRowIds((current) => removeMissingRows(current, items));
    }, [items]);

    let lastStreamingTurnId: null | string = null;
    for (const item of items) {
        if (item.kind === "turn" && item.streaming) {
            lastStreamingTurnId = item.id;
        }
    }
    const streaming = lastStreamingTurnId !== null || activityLabel !== null;

    const { atBottom, reportMeasured, scrollToBottom, settled, viewportRef } = useAutoScroll({
        enabled: true,
        initialBottom: true,
        streaming,
    });

    const queuedCount = queuedEntries?.length ?? 0;
    const prevTrailingRef = useRef<{
        readonly notice: null | SessionActivityNotice;
        readonly queuedCount: number;
    }>({
        notice: activityNotice,
        queuedCount,
    });

    useEffect(() => {
        const prev = prevTrailingRef.current;
        const noticeChanged = activityNotice !== null && activityNotice !== prev.notice;
        const queueAdded = queuedCount > prev.queuedCount;
        if ((noticeChanged || queueAdded) && atBottom) {
            scrollToBottom("auto");
        }
        prevTrailingRef.current = {
            notice: activityNotice,
            queuedCount,
        };
    }, [activityNotice, atBottom, queuedCount, scrollToBottom]);

    const handleViewportRef = useCallback(
        (node: HTMLDivElement | null) => {
            viewportNodeRef.current = node;
            viewportRef(node);
        },
        [viewportRef],
    );

    const handleRowOpenChange = useCallback((rowId: string, open: boolean) => {
        setCollapsedRowIds((current) => {
            const isOpen = !current.has(rowId);
            if (isOpen === open) {
                return current;
            }
            const next = new Set(current);
            if (open) {
                next.delete(rowId);
            } else {
                next.add(rowId);
            }
            return next;
        });
    }, []);

    const handleJumpToBottom = () => {
        scrollToBottom("smooth");
        viewportNodeRef.current?.focus({ preventScroll: true });
    };

    const handleJumpBlur = (event: FocusEvent<HTMLButtonElement>) => {
        if (atBottom && event.relatedTarget === null) {
            viewportNodeRef.current?.focus({ preventScroll: true });
        }
    };

    const showJumpButton = !atBottom;

    return (
        <div className={cn(styles.root, className)}>
            <ScrollArea
                className={styles.scroll}
                contentClassName={styles.content}
                label={label}
                labelledBy={labelledBy}
                landmark
                viewportClassName={cn(styles.viewport, edgeFade && styles.viewportFade)}
                viewportRef={handleViewportRef}
            >
                <div
                    className={styles.column}
                    data-empty={items.length === 0 ? "true" : undefined}
                    data-pending={settled ? undefined : "true"}
                >
                    {items.length > 0 ? (
                        <TranscriptList
                            activityLabel={activityLabel}
                            atBottom={atBottom}
                            collapsedRowIds={collapsedRowIds}
                            droppedLeadingEntries={droppedLeadingEntries}
                            onMeasured={reportMeasured}
                            onOpenLink={onOpenLink}
                            onRowOpenChange={handleRowOpenChange}
                            rows={items}
                            scrollRef={viewportNodeRef}
                            streamingTurnId={lastStreamingTurnId}
                        />
                    ) : null}
                    {lastStreamingTurnId === null && activityLabel !== null ? (
                        <WorkingIndicator label={activityLabel} />
                    ) : null}
                    {activityNotice !== null ? (
                        <Notice
                            className={styles.activityNotice}
                            live={activityNotice.tone === "error" ? "alert" : "status"}
                            tone={activityNotice.tone}
                        >
                            {activityNotice.message}
                        </Notice>
                    ) : null}
                    {queuedEntries !== undefined ? (
                        <TranscriptQueue clearing={clearingQueue} entries={queuedEntries} onClearQueue={onClearQueue} />
                    ) : null}
                </div>
            </ScrollArea>

            <div
                aria-hidden={!showJumpButton}
                className={styles.jumpOverlay}
                data-visible={showJumpButton ? "true" : undefined}
                inert={!showJumpButton}
            >
                <Button
                    className={styles.jumpButton}
                    data-visible={showJumpButton ? "true" : undefined}
                    onBlur={handleJumpBlur}
                    onClick={handleJumpToBottom}
                    radius="medium"
                    type="button"
                    variant="secondary"
                >
                    <Icon className={styles.jumpIcon} size="no-container">
                        <ArrowDown strokeWidth={1.75} />
                    </Icon>
                    To bottom
                </Button>
            </div>
        </div>
    );
}

function TranscriptList({
    activityLabel,
    atBottom,
    collapsedRowIds,
    droppedLeadingEntries,
    onMeasured,
    onOpenLink,
    onRowOpenChange,
    rows,
    scrollRef,
    streamingTurnId,
}: TranscriptListProps): ReactElement {
    const context: TranscriptRowContext = {
        activityLabel,
        collapsedRowIds,
        onOpenLink,
        onRowOpenChange,
        streamingTurnId,
    };
    const keepMounted = useMemo(() => pinnedStreamingIndexes(rows, streamingTurnId), [rows, streamingTurnId]);
    const holdReleasedPosition = droppedLeadingEntries && !atBottom;

    return (
        <Virtualizer
            data={rows}
            keepMounted={keepMounted}
            onResize={onMeasured}
            scrollRef={scrollRef}
            shift={holdReleasedPosition}
        >
            {(row, index) => (
                <div
                    className={styles.row}
                    data-first={index === 0 ? "true" : undefined}
                    data-last={index === rows.length - 1 ? "true" : undefined}
                    data-slot="transcript-row"
                    key={row.id}
                >
                    {renderTranscriptRow(row, context)}
                </div>
            )}
        </Virtualizer>
    );
}

/** Memoized virtualized conversation view. */
export const Transcript = memo(TranscriptInner);
