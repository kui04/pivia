import {
    Button,
    Dialog,
    DialogTitle,
    Icon,
    IconButton,
    Input,
    Menu,
    MenuItem,
    ScrollArea,
    VisuallyHidden,
} from "@components";
import {
    Bookmark,
    Check,
    ChevronDown,
    ChevronRight,
    Copy,
    Ellipsis,
    GitBranch,
    GitFork,
    Search,
    Tag,
    X,
} from "lucide-react";
import {
    type CSSProperties,
    type KeyboardEvent,
    memo,
    type RefObject,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import type { CachedSessionEntry } from "@/core/cache";

import { showError } from "@/core/toast";
import { useLongPress } from "@/shared/hooks";
import { Clipboard } from "@/shared/utils";

import styles from "./SessionTreeDialog.module.css";
import { buildSessionTreeLayout, type SessionTreeLayout, type SessionTreeNodeKind, type SessionTreeRow } from "./tree";

const EMPTY_SESSION_TREE_LAYOUT: SessionTreeLayout = {
    foldableBranchIds: [],
    maxLane: 0,
    rows: [],
};

const KIND_LABELS: Record<SessionTreeNodeKind, string> = {
    assistant: "assistant",
    bash: "bash",
    branch_summary: "branch",
    compaction: "compact",
    custom_message: "note",
    settings: "meta",
    toolResult: "tool",
    user: "user",
};

const CLOCK_FORMATTER = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
});

const LANE_WIDTH = 18;
const NODE_GAP = 14;
// 20px circle center - 4px radius puts the left edge of lane 0 flush with the 16px outer padding.
const PAD_X = 20;
const ROW_HEIGHT = 36;

/** Props for {@link SessionTreeDialog}. */
export interface SessionTreeDialogProps {
    /** True while a fork or clone request is in flight. */
    readonly branchPending?: boolean | undefined;
    /** Full transcript entry list for the current session. */
    readonly entries: readonly CachedSessionEntry[];
    /** Entry id of the active leaf (`HEAD`), or `null` when empty. */
    readonly leafId: null | string;
    /**
     * Creates a branched session (`before` = Fork user turn, `at` = Clone up to entry).
     * Returns `selectedText` on the response payload for seeding the target editor when applicable.
     */
    readonly onBranchSession?: ((entryId: string, position: "at" | "before") => Promise<void> | void) | undefined;
    /** Optional notification hook invoked after copying an entry's text. */
    readonly onCopyEntry?: ((text: string, row: SessionTreeRow) => void) | undefined;
    /**
     * TODO(protocol): Wire to Pi `AgentSession.navigateTree(targetId, { summarize, customInstructions, label })`
     * returning `{ editorText, cancelled }` once exposed via `@pivia/protocol` and `packages/server`.
     */
    readonly onNavigateTree?: ((entryId: string) => Promise<void> | void) | undefined;
    /** Controlled open state callback for the modal dialog. */
    readonly onOpenChange: (open: boolean) => void;
    /**
     * TODO(protocol): Wire to Pi `SessionManager.appendLabelChange` once label mutation exists in
     * `@pivia/protocol` and `packages/server`.
     */
    readonly onUpdateLabel?: ((entryId: string, label: string | undefined) => Promise<void> | void) | undefined;
    /** Controlled open state of the modal dialog. */
    readonly open: boolean;
    /** Accessible session title announced by screen readers on the hidden dialog title. */
    readonly sessionTitle?: string | undefined;
}

interface MenuTarget {
    readonly anchor: HTMLElement;
    readonly entryId: string;
}

interface TreeRowItemProps {
    readonly editingLabelId: null | string;
    readonly isMenuOpen: boolean;
    readonly isRovingAnchor: boolean;
    readonly labelDraft: string;
    readonly labelInputRef: RefObject<HTMLInputElement | null>;
    readonly onCancelLabel: () => void;
    readonly onCommitLabel: (entryId: string, value: string) => Promise<void>;
    readonly onFocusRow: (entryId: string) => void;
    readonly onLabelDraftChange: (value: string) => void;
    readonly onOpenMenu: (entryId: string, anchor: HTMLElement) => void;
    readonly onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: SessionTreeRow) => void;
    readonly onToggleFold: (entryId: string) => void;
    readonly registerMenuButtonRef: (entryId: string, element: HTMLButtonElement | null) => void;
    readonly registerRowRef: (entryId: string, element: HTMLDivElement | null) => void;
    readonly row: SessionTreeRow;
    readonly suppressLabelBlurRef: RefObject<boolean>;
}

function buildEdgePath(parentLane: number, parentRowIndex: number, lane: number, rowIndex: number): string {
    const x1 = laneX(parentLane);
    const y1 = rowCenterY(parentRowIndex);
    const x2 = laneX(lane);
    const y2 = rowCenterY(rowIndex);

    if (x1 === x2) {
        return `M ${x1} ${y1} L ${x2} ${y2}`;
    }

    const midY = y1 + (y2 - y1) * 0.45;
    return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

function formatClockTime(timestamp: string): string {
    const parsed = Date.parse(timestamp);
    return Number.isNaN(parsed) ? "" : CLOCK_FORMATTER.format(parsed);
}

function formatRowTitle(row: SessionTreeRow): string {
    if (row.kind === "toolResult" && row.toolName && !row.title.startsWith(row.toolName)) {
        return `${row.toolName}: ${row.title}`;
    }
    return row.title;
}

function laneX(lane: number): number {
    return PAD_X + lane * LANE_WIDTH;
}

function rowCenterY(rowIndex: number): number {
    return rowIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
}

const TreeRowItem = memo(function TreeRowItem({
    editingLabelId,
    isMenuOpen,
    isRovingAnchor,
    labelDraft,
    labelInputRef,
    onCancelLabel,
    onCommitLabel,
    onFocusRow,
    onLabelDraftChange,
    onOpenMenu,
    onRowKeyDown,
    onToggleFold,
    registerMenuButtonRef,
    registerRowRef,
    row,
    suppressLabelBlurRef,
}: TreeRowItemProps) {
    const rowElRef = useRef<HTMLDivElement>(null);
    const menuBtnRef = useRef<HTMLButtonElement>(null);

    const longPress = useLongPress<HTMLDivElement>({
        disabled: editingLabelId === row.entryId,
        onLongPress: () => {
            const anchor = menuBtnRef.current ?? rowElRef.current;
            if (anchor !== null) {
                onOpenMenu(row.entryId, anchor);
            }
        },
    });

    const isEditingLabel = editingLabelId === row.entryId;
    const kindTag = KIND_LABELS[row.kind];
    const timeLabel = formatClockTime(row.timestamp);
    const rowIndent = PAD_X + row.lane * LANE_WIDTH + NODE_GAP;

    return (
        <div
            aria-expanded={row.isFoldable ? !row.isFolded : undefined}
            aria-level={row.depth + 1}
            aria-selected={row.isCurrentLeaf}
            className={styles.row}
            data-menu-open={isMenuOpen}
            onFocus={() => onFocusRow(row.entryId)}
            onKeyDown={(event) => onRowKeyDown(event, row)}
            {...longPress.handlers}
            ref={(element) => {
                rowElRef.current = element;
                registerRowRef(row.entryId, element);
            }}
            role="treeitem"
            style={{ paddingInlineStart: `${rowIndent}px` }}
            tabIndex={isRovingAnchor ? 0 : -1}
        >
            <span
                className={styles.kindTag}
                data-kind={row.isError ? "error" : row.kind === "user" ? "user" : "default"}
            >
                {kindTag}
            </span>
            <span className={styles.rowTitle}>{formatRowTitle(row)}</span>
            {isEditingLabel ? (
                <span className={styles.labelChipEditing}>
                    <span aria-hidden="true" className={styles.labelHash}>
                        #
                    </span>
                    <input
                        aria-label="Bookmark label"
                        className={styles.labelPillInput}
                        onBlur={() => {
                            if (suppressLabelBlurRef.current) {
                                return;
                            }
                            void onCommitLabel(row.entryId, labelDraft);
                        }}
                        onChange={(event) => onLabelDraftChange(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                event.stopPropagation();
                                void onCommitLabel(row.entryId, labelDraft);
                            } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                onCancelLabel();
                            }
                        }}
                        placeholder="label"
                        ref={labelInputRef}
                        size={Math.max(labelDraft.length + 1, 5)}
                        type="text"
                        value={labelDraft}
                    />
                </span>
            ) : row.label ? (
                <span className={styles.labelChip}>
                    <span className={styles.labelChipText}>#{row.label}</span>
                </span>
            ) : null}
            {row.isCurrentLeaf ? <span className={styles.headChip}>HEAD</span> : null}
            {row.isFoldable ? (
                <button
                    aria-label={
                        row.isFolded
                            ? row.hiddenCount > 0
                                ? `Expand branch +${row.hiddenCount}`
                                : "Expand branch"
                            : "Collapse branch"
                    }
                    className={styles.foldToggle}
                    onClick={() => onToggleFold(row.entryId)}
                    tabIndex={-1}
                    type="button"
                >
                    <Icon size="sm">{row.isFolded ? <ChevronRight /> : <ChevronDown />}</Icon>
                    {row.isFolded && row.hiddenCount > 0 ? `+${row.hiddenCount}` : null}
                </button>
            ) : null}
            <div className={styles.trailingSlot}>
                {timeLabel ? (
                    <span aria-hidden="true" className={styles.timestamp}>
                        {timeLabel}
                    </span>
                ) : null}
                <div className={styles.rowActions}>
                    <button
                        aria-expanded={isMenuOpen}
                        aria-haspopup="menu"
                        aria-label="More actions"
                        className={styles.menuButton}
                        onClick={(event) => {
                            if (longPress.consumeLongPress()) {
                                return;
                            }
                            onOpenMenu(row.entryId, event.currentTarget);
                        }}
                        ref={(element) => {
                            menuBtnRef.current = element;
                            registerMenuButtonRef(row.entryId, element);
                        }}
                        tabIndex={-1}
                        type="button"
                    >
                        <Icon size="sm">
                            <Ellipsis />
                        </Icon>
                    </button>
                </div>
            </div>
        </div>
    );
});

/** Git-style session tree modal for searching, folding, bookmarking, and branching turns. */
export const SessionTreeDialog = memo(function SessionTreeDialog({
    branchPending = false,
    entries,
    leafId,
    onBranchSession,
    onCopyEntry,
    onNavigateTree,
    onOpenChange,
    onUpdateLabel,
    open,
    sessionTitle,
}: SessionTreeDialogProps) {
    const [copiedId, setCopiedId] = useState<null | string>(null);
    const [draftLabels, setDraftLabels] = useState<ReadonlyMap<string, null | string>>(() => new Map());
    const [editingLabelId, setEditingLabelId] = useState<null | string>(null);
    const [foldedIds, setFoldedIds] = useState<ReadonlySet<string>>(() => new Set());
    const [focusedId, setFocusedId] = useState<null | string>(null);
    const [labelDraft, setLabelDraft] = useState("");
    const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
    const [search, setSearch] = useState("");

    const branchLockRef = useRef(false);
    const copyTimerRef = useRef<null | ReturnType<typeof setTimeout>>(null);
    const labelInputRef = useRef<HTMLInputElement>(null);
    const menuButtonRefs = useRef(new Map<string, HTMLButtonElement>());
    const rowRefs = useRef(new Map<string, HTMLDivElement>());
    const searchInputRef = useRef<HTMLInputElement>(null);
    const startingLabelEditRef = useRef(false);
    const suppressLabelBlurRef = useRef(false);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current !== null) {
                clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (editingLabelId === null) {
            return;
        }
        // Delay focus by one frame so closing the Base UI Menu does not restore focus away.
        const raf = requestAnimationFrame(() => {
            startingLabelEditRef.current = false;
            labelInputRef.current?.focus();
        });
        return () => cancelAnimationFrame(raf);
    }, [editingLabelId]);

    const handleDialogOpenChange = useCallback(
        (nextOpen: boolean) => {
            if (!nextOpen) {
                if (copyTimerRef.current !== null) {
                    clearTimeout(copyTimerRef.current);
                    copyTimerRef.current = null;
                }
                suppressLabelBlurRef.current = true;
                setCopiedId(null);
                setDraftLabels(new Map());
                setEditingLabelId(null);
                setFoldedIds(new Set());
                setFocusedId(null);
                setLabelDraft("");
                setMenuTarget(null);
                setSearch("");
            }
            onOpenChange(nextOpen);
        },
        [onOpenChange],
    );

    // The dialog stays mounted while closed; rebuilding the full tree on every transcript entry
    // is wasted work and dominates commit time under CPU throttling.
    const layout = useMemo(
        () =>
            open
                ? buildSessionTreeLayout({
                      entries,
                      filter: "default",
                      foldedIds,
                      labelOverrides: draftLabels,
                      leafId,
                      search,
                  })
                : EMPTY_SESSION_TREE_LAYOUT,
        [draftLabels, entries, foldedIds, leafId, open, search],
    );

    const rows = layout.rows;
    const focusedRow = useMemo(() => {
        if (focusedId === null) {
            return null;
        }
        return rows.find((row) => row.entryId === focusedId) ?? null;
    }, [focusedId, rows]);

    const menuRow = useMemo(() => {
        if (menuTarget === null) {
            return null;
        }
        return rows.find((row) => row.entryId === menuTarget.entryId) ?? null;
    }, [menuTarget, rows]);

    const toggleFold = useCallback((entryId: string) => {
        setFoldedIds((prev) => {
            const next = new Set(prev);
            if (next.has(entryId)) {
                next.delete(entryId);
            } else {
                next.add(entryId);
            }
            return next;
        });
    }, []);

    const openMenuForRow = useCallback((entryId: string, anchor: HTMLElement) => {
        setMenuTarget({ anchor, entryId });
    }, []);

    const registerMenuButtonRef = useCallback((entryId: string, element: HTMLButtonElement | null) => {
        if (element === null) {
            menuButtonRefs.current.delete(entryId);
        } else {
            menuButtonRefs.current.set(entryId, element);
        }
    }, []);

    const registerRowRef = useCallback((entryId: string, element: HTMLDivElement | null) => {
        if (element === null) {
            rowRefs.current.delete(entryId);
        } else {
            rowRefs.current.set(entryId, element);
        }
    }, []);

    const startLabelEdit = useCallback((row: SessionTreeRow) => {
        startingLabelEditRef.current = true;
        suppressLabelBlurRef.current = false;
        setMenuTarget(null);
        setLabelDraft("");
        setEditingLabelId(row.entryId);
    }, []);

    const cancelLabelEdit = useCallback(() => {
        suppressLabelBlurRef.current = true;
        setEditingLabelId(null);
        setLabelDraft("");
    }, []);

    const applyLabelChange = useCallback(
        async (targetId: string, nextLabel: string | undefined) => {
            if (onUpdateLabel !== undefined) {
                try {
                    await onUpdateLabel(targetId, nextLabel);
                } catch (err) {
                    showError({
                        description: err instanceof Error ? err.message : undefined,
                        id: "session-tree-label",
                        title: "Could not update label",
                    });
                }
                return;
            }

            // TODO(protocol): Persist label changes via server RPC once supported by `@pivia/protocol`.
            setDraftLabels((prev) => {
                const next = new Map(prev);
                next.set(targetId, nextLabel ?? null);
                return next;
            });
        },
        [onUpdateLabel],
    );

    const commitLabel = useCallback(
        async (targetId: string, rawValue: string) => {
            suppressLabelBlurRef.current = true;
            const trimmed = rawValue.trim();
            setEditingLabelId(null);
            setLabelDraft("");

            // Empty submission acts as cancel rather than creating or overwriting a label.
            if (trimmed.length === 0) {
                return;
            }
            await applyLabelChange(targetId, trimmed);
        },
        [applyLabelChange],
    );

    const handleCopy = useCallback(
        async (row: SessionTreeRow) => {
            try {
                await Clipboard.copy(row.fullText);
                setCopiedId(row.entryId);
                onCopyEntry?.(row.fullText, row);
                if (copyTimerRef.current !== null) {
                    clearTimeout(copyTimerRef.current);
                }
                copyTimerRef.current = setTimeout(() => {
                    setCopiedId(null);
                    copyTimerRef.current = null;
                }, 1400);
            } catch (err) {
                showError({
                    description: err instanceof Error ? err.message : undefined,
                    id: "session-tree-copy",
                    title: "Could not copy entry text",
                });
            }
        },
        [onCopyEntry],
    );

    const handleBranch = useCallback(
        async (entryId: string, position: "at" | "before") => {
            if (onBranchSession === undefined || branchPending || branchLockRef.current) {
                return;
            }
            branchLockRef.current = true;
            try {
                await onBranchSession(entryId, position);
            } catch (err) {
                showError({
                    description: err instanceof Error ? err.message : undefined,
                    id: "session-tree-branch",
                    title: position === "before" ? "Could not fork branch" : "Could not clone branch",
                });
            } finally {
                branchLockRef.current = false;
            }
        },
        [branchPending, onBranchSession],
    );

    const handleNavigate = useCallback(
        async (entryId: string) => {
            if (onNavigateTree === undefined) {
                return;
            }
            try {
                await onNavigateTree(entryId);
            } catch (err) {
                showError({
                    description: err instanceof Error ? err.message : undefined,
                    id: "session-tree-navigate",
                    title: "Could not switch branch",
                });
            }
        },
        [onNavigateTree],
    );

    const moveFocus = useCallback(
        (currentIndex: number, delta: number) => {
            const target = rows[Math.max(0, Math.min(rows.length - 1, currentIndex + delta))];
            if (target !== undefined) {
                setFocusedId(target.entryId);
                const el = rowRefs.current.get(target.entryId);
                el?.focus();
                el?.scrollIntoView({ block: "nearest" });
            }
        },
        [rows],
    );

    useEffect(() => {
        if (!open) {
            return;
        }
        const onKeyDown = (event: globalThis.KeyboardEvent) => {
            if (
                editingLabelId === null &&
                event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                (event.code === "KeyL" || event.key.toLowerCase() === "l")
            ) {
                const target = focusedRow ?? rows.find((row) => row.isCurrentLeaf) ?? rows[0] ?? null;
                if (target !== null) {
                    event.preventDefault();
                    startLabelEdit(target);
                }
            }
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [editingLabelId, focusedRow, open, rows, startLabelEdit]);

    const handleSearchKeyDown = useCallback(
        (event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "ArrowDown" && rows.length > 0) {
                event.preventDefault();
                const target = rows[0];
                if (target !== undefined) {
                    setFocusedId(target.entryId);
                    rowRefs.current.get(target.entryId)?.focus();
                }
            }
        },
        [rows],
    );

    const handleRowKeyDown = useCallback(
        (event: KeyboardEvent<HTMLDivElement>, row: SessionTreeRow) => {
            if (editingLabelId === row.entryId) {
                return;
            }
            switch (event.key) {
                case "ArrowDown": {
                    event.preventDefault();
                    moveFocus(row.rowIndex, 1);
                    break;
                }
                case "ArrowLeft": {
                    event.preventDefault();
                    if (row.isFoldable && !row.isFolded) {
                        toggleFold(row.entryId);
                    } else if (row.parentRowIndex !== null) {
                        const parentRow = rows[row.parentRowIndex];
                        if (parentRow !== undefined) {
                            setFocusedId(parentRow.entryId);
                            const el = rowRefs.current.get(parentRow.entryId);
                            el?.focus();
                            el?.scrollIntoView({ block: "nearest" });
                        }
                    }
                    break;
                }
                case "ArrowRight": {
                    event.preventDefault();
                    if (row.isFoldable && row.isFolded) {
                        toggleFold(row.entryId);
                    } else {
                        moveFocus(row.rowIndex, 1);
                    }
                    break;
                }
                case "ArrowUp": {
                    event.preventDefault();
                    if (row.rowIndex === 0) {
                        searchInputRef.current?.focus();
                    } else {
                        moveFocus(row.rowIndex, -1);
                    }
                    break;
                }
                case "Enter": {
                    event.preventDefault();
                    const anchor = menuButtonRefs.current.get(row.entryId) ?? rowRefs.current.get(row.entryId);
                    if (anchor !== undefined) {
                        openMenuForRow(row.entryId, anchor);
                    }
                    break;
                }
            }
        },
        [editingLabelId, moveFocus, openMenuForRow, rows, toggleFold],
    );

    const gutterWidth = PAD_X * 2 + layout.maxLane * LANE_WIDTH;
    const svgHeight = rows.length * ROW_HEIGHT;
    const rovingAnchorId = focusedRow?.entryId ?? rows[0]?.entryId ?? null;
    const popupStyle = useMemo(() => ({ "--tree-row-height": `${ROW_HEIGHT}px` }) as CSSProperties, []);

    return (
        <Dialog
            className={styles.popup}
            initialFocus={searchInputRef}
            onOpenChange={handleDialogOpenChange}
            open={open}
        >
            <VisuallyHidden as="div">
                <DialogTitle>{sessionTitle ? `Session Tree · ${sessionTitle}` : "Session Tree"}</DialogTitle>
            </VisuallyHidden>
            <div className={styles.popupInner} style={popupStyle}>
                <div className={styles.toolbar}>
                    <div className={styles.searchField}>
                        <Icon className={styles.searchIcon} size="sm">
                            <Search />
                        </Icon>
                        <Input
                            aria-label="Filter session tree"
                            className={styles.searchInput}
                            onChange={(event) => setSearch(event.target.value)}
                            onKeyDown={handleSearchKeyDown}
                            placeholder="Filter branches, entries, or #label..."
                            ref={searchInputRef}
                            value={search}
                        />
                        {search.length > 0 ? (
                            <IconButton
                                className={styles.clearSearch}
                                label="Clear search"
                                onClick={() => {
                                    setSearch("");
                                    searchInputRef.current?.focus();
                                }}
                                size="sm"
                                type="button"
                            >
                                <X />
                            </IconButton>
                        ) : null}
                    </div>
                </div>

                <ScrollArea
                    className={styles.viewport}
                    contentClassName={styles.scrollContent}
                    viewportClassName={styles.scrollViewport}
                    viewportTabIndex={-1}
                >
                    {rows.length === 0 ? (
                        <div className={styles.emptyState}>
                            <span>No entries match the current filter.</span>
                            {search !== "" ? (
                                <Button onClick={() => setSearch("")} size="md" type="button" variant="secondary">
                                    Clear filter
                                </Button>
                            ) : null}
                        </div>
                    ) : (
                        <div className={styles.treeCanvas}>
                            <svg aria-hidden="true" className={styles.svgLayer} height={svgHeight} width={gutterWidth}>
                                {rows.map((row) => {
                                    if (row.parentLane === null || row.parentRowIndex === null) {
                                        return null;
                                    }
                                    return (
                                        <path
                                            className={styles.edge}
                                            d={buildEdgePath(
                                                row.parentLane,
                                                row.parentRowIndex,
                                                row.lane,
                                                row.rowIndex,
                                            )}
                                            data-tone={row.tone}
                                            key={`edge-${row.entryId}`}
                                        />
                                    );
                                })}

                                {rows.map((row) => {
                                    if (!row.isFolded) {
                                        return null;
                                    }
                                    const x = laneX(row.lane);
                                    const y = rowCenterY(row.rowIndex);
                                    return (
                                        <line
                                            className={styles.foldStub}
                                            data-tone={row.tone}
                                            key={`stub-${row.entryId}`}
                                            x1={x}
                                            x2={x + 12}
                                            y1={y + 4}
                                            y2={y + 12}
                                        />
                                    );
                                })}

                                {rows.map((row) => (
                                    <circle
                                        className={styles.nodeDot}
                                        cx={laneX(row.lane)}
                                        cy={rowCenterY(row.rowIndex)}
                                        data-tone={row.tone}
                                        key={`node-${row.entryId}`}
                                        r={4}
                                    />
                                ))}
                            </svg>

                            <div aria-label="Session tree entries" className={styles.rows} role="tree">
                                {rows.map((row) => (
                                    <TreeRowItem
                                        editingLabelId={editingLabelId}
                                        isMenuOpen={menuRow?.entryId === row.entryId}
                                        isRovingAnchor={rovingAnchorId === row.entryId}
                                        key={row.entryId}
                                        labelDraft={labelDraft}
                                        labelInputRef={labelInputRef}
                                        onCancelLabel={cancelLabelEdit}
                                        onCommitLabel={commitLabel}
                                        onFocusRow={setFocusedId}
                                        onLabelDraftChange={setLabelDraft}
                                        onOpenMenu={openMenuForRow}
                                        onRowKeyDown={handleRowKeyDown}
                                        onToggleFold={toggleFold}
                                        registerMenuButtonRef={registerMenuButtonRef}
                                        registerRowRef={registerRowRef}
                                        row={row}
                                        suppressLabelBlurRef={suppressLabelBlurRef}
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                </ScrollArea>

                <Menu
                    align="end"
                    anchor={menuTarget?.anchor ?? null}
                    onOpenChange={(nextOpen) => {
                        if (!nextOpen) {
                            const closedId = menuTarget?.entryId;
                            setMenuTarget(null);
                            if (
                                closedId !== undefined &&
                                !startingLabelEditRef.current &&
                                editingLabelId !== closedId
                            ) {
                                rowRefs.current.get(closedId)?.focus({ preventScroll: true });
                            }
                        }
                    }}
                    open={menuRow !== null}
                >
                    {menuRow !== null ? (
                        <>
                            <MenuItem
                                disabled={!menuRow.canFork || branchPending || onBranchSession === undefined}
                                icon={<GitFork />}
                                onClick={() => void handleBranch(menuRow.entryId, "before")}
                            >
                                Fork
                            </MenuItem>
                            <MenuItem
                                disabled={!menuRow.canClone || branchPending || onBranchSession === undefined}
                                icon={<GitBranch />}
                                onClick={() => void handleBranch(menuRow.entryId, "at")}
                            >
                                Clone
                            </MenuItem>
                            <MenuItem
                                icon={copiedId === menuRow.entryId ? <Check /> : <Copy />}
                                onClick={() => void handleCopy(menuRow)}
                            >
                                {copiedId === menuRow.entryId ? "Copied" : "Copy"}
                            </MenuItem>
                            <MenuItem icon={<Tag />} onClick={() => startLabelEdit(menuRow)} shortcut="Alt+L">
                                {onUpdateLabel === undefined ? "Label (TODO)" : "Label"}
                            </MenuItem>
                            {menuRow.label !== undefined ? (
                                <MenuItem
                                    icon={<X />}
                                    onClick={() => void applyLabelChange(menuRow.entryId, undefined)}
                                >
                                    {onUpdateLabel === undefined ? "Remove label (TODO)" : "Remove label"}
                                </MenuItem>
                            ) : null}
                            <MenuItem
                                disabled={onNavigateTree === undefined || menuRow.isCurrentLeaf}
                                icon={<Bookmark />}
                                onClick={() => void handleNavigate(menuRow.entryId)}
                            >
                                {onNavigateTree === undefined ? "Set HEAD (TODO)" : "Set HEAD"}
                            </MenuItem>
                        </>
                    ) : null}
                </Menu>
            </div>
        </Dialog>
    );
});
