import type { SessionId } from "@pivia/protocol";

import { IconButton, Menu, MenuItem, MenuSeparator, type SplitAxis } from "@components";
import {
    Copy,
    CopyPlus,
    EllipsisVertical,
    Pencil,
    Pin,
    PinOff,
    Plug,
    SquareSplitHorizontal,
    SquareSplitVertical,
    Unplug,
} from "lucide-react";
import { type DragEvent, memo, type ReactElement, useState } from "react";

import { useLongPress } from "@/shared/hooks";
import { Formatter } from "@/shared/utils";

import { sessionRowStatus, type SessionRowView } from "../../store";
import styles from "./SessionRow.module.css";

const NEEDS_INPUT_LABEL = "Needs your answer";

/** Grouped action callbacks shared across {@link SessionRow} instances. */
export interface SessionRowActions {
    readonly onAttach?: ((id: SessionId) => void) | undefined;
    readonly onClone?: ((id: SessionId) => void) | undefined;
    readonly onCopyId: (id: SessionId) => void;
    readonly onDetach?: ((id: SessionId) => void) | undefined;
    readonly onDragEnd?: (() => void) | undefined;
    readonly onDragStart?: ((id: SessionId, title: string, event: DragEvent<HTMLElement>) => void) | undefined;
    readonly onRename?: ((id: SessionId) => void) | undefined;
    readonly onSelect: (id: SessionId) => void;
    readonly onSplit?: ((id: SessionId, axis: SplitAxis) => void) | undefined;
    readonly onTogglePin: (id: SessionId) => void;
}

/** Props for {@link SessionRow}. */
export interface SessionRowProps {
    readonly actions: SessionRowActions;
    readonly canSplitColumn?: boolean | undefined;
    readonly canSplitRow?: boolean | undefined;
    /** Passed from the parent list so rows do not subscribe individually to `(hover: none)`. */
    readonly hoverless?: boolean | undefined;
    /** True when the session is currently attached/open in this client. */
    readonly locallyAttached?: boolean | undefined;
    /** True while the session runtime awaits an extension dialog reply. */
    readonly needsInput?: boolean | undefined;
    readonly nowMs: number;
    readonly session: SessionRowView;
}

/**
 * One session entry in the workspace sidebar.
 *
 * Uses a primary `<button>` with a sibling action group (never nested buttons) so keyboard focus
 * reaches selection and row actions independently.
 */
export const SessionRow = memo(SessionRowInner, areSessionRowPropsEqual);

function areSessionRowPropsEqual(prev: SessionRowProps, next: SessionRowProps): boolean {
    if (
        prev.actions !== next.actions ||
        prev.canSplitColumn !== next.canSplitColumn ||
        prev.canSplitRow !== next.canSplitRow ||
        prev.hoverless !== next.hoverless ||
        prev.locallyAttached !== next.locallyAttached ||
        prev.needsInput !== next.needsInput ||
        prev.nowMs !== next.nowMs
    ) {
        return false;
    }

    const a = prev.session;
    const b = next.session;
    return (
        a.attachedClients === b.attachedClients &&
        a.createdAtMs === b.createdAtMs &&
        a.cwd === b.cwd &&
        a.id === b.id &&
        a.named === b.named &&
        a.pinned === b.pinned &&
        a.runtimeState === b.runtimeState &&
        a.selected === b.selected &&
        a.title === b.title
    );
}

function SessionRowInner({
    actions,
    canSplitColumn = true,
    canSplitRow = true,
    hoverless = false,
    locallyAttached = false,
    needsInput = false,
    nowMs,
    session,
}: SessionRowProps): ReactElement {
    const [menuOpen, setMenuOpen] = useState(false);
    const longPress = useLongPress<HTMLButtonElement>({
        onLongPress: () => {
            setMenuOpen(true);
        },
    });

    const handleSelect = (): void => {
        if (longPress.consumeLongPress()) {
            return;
        }
        actions.onSelect(session.id);
    };

    const status = sessionRowStatus(session);
    const hasLeadingActions = actions.onSplit !== undefined || hoverless;
    const hasRuntimeActions =
        actions.onAttach !== undefined ||
        actions.onDetach !== undefined ||
        actions.onRename !== undefined ||
        actions.onClone !== undefined;

    return (
        <li className={styles.item} data-open={menuOpen} data-selected={session.selected}>
            <button
                aria-current={session.selected ? "true" : undefined}
                className={styles.select}
                draggable={actions.onDragStart !== undefined}
                onClick={handleSelect}
                onContextMenu={(event) => {
                    event.preventDefault();
                }}
                onDragEnd={actions.onDragEnd}
                onDragStart={
                    actions.onDragStart === undefined
                        ? undefined
                        : (event) => {
                              actions.onDragStart?.(session.id, session.title, event);
                          }
                }
                {...longPress.handlers}
                type="button"
            >
                <span className={styles.title} data-named={session.named} title={session.title}>
                    {session.title}
                </span>
                <span
                    className={styles.age}
                    data-state={needsInput ? "needs-input" : status.kind === "active" ? status.state : undefined}
                >
                    {needsInput ? (
                        <span aria-label={NEEDS_INPUT_LABEL} className={styles.indicator} role="img" />
                    ) : status.kind === "idle" ? (
                        Formatter.relativeAge(session.createdAtMs, nowMs)
                    ) : (
                        <span aria-label={status.label} className={styles.indicator} role="img" />
                    )}
                </span>
            </button>

            <span className={styles.actions}>
                <IconButton
                    aria-pressed={session.pinned}
                    label={session.pinned ? "Unpin session" : "Pin session"}
                    onClick={() => {
                        actions.onTogglePin(session.id);
                    }}
                    type="button"
                >
                    {session.pinned ? <PinOff /> : <Pin />}
                </IconButton>
                <Menu
                    align="end"
                    onOpenChange={setMenuOpen}
                    open={menuOpen}
                    trigger={
                        <IconButton label="Session actions" type="button">
                            <EllipsisVertical />
                        </IconButton>
                    }
                >
                    {actions.onSplit === undefined ? null : (
                        <>
                            <MenuItem
                                disabled={!canSplitRow}
                                icon={<SquareSplitHorizontal />}
                                onClick={() => {
                                    actions.onSplit?.(session.id, "horizontal");
                                }}
                            >
                                Split right
                            </MenuItem>
                            <MenuItem
                                disabled={!canSplitColumn}
                                icon={<SquareSplitVertical />}
                                onClick={() => {
                                    actions.onSplit?.(session.id, "vertical");
                                }}
                            >
                                Split down
                            </MenuItem>
                        </>
                    )}
                    {hoverless ? (
                        <MenuItem
                            icon={session.pinned ? <PinOff /> : <Pin />}
                            onClick={() => {
                                actions.onTogglePin(session.id);
                            }}
                        >
                            {session.pinned ? "Unpin session" : "Pin session"}
                        </MenuItem>
                    ) : null}
                    {hasLeadingActions ? <MenuSeparator /> : null}
                    {actions.onAttach === undefined ? null : (
                        <MenuItem
                            disabled={locallyAttached}
                            icon={<Plug />}
                            onClick={() => {
                                actions.onAttach?.(session.id);
                            }}
                        >
                            Attach
                        </MenuItem>
                    )}
                    {actions.onDetach === undefined ? null : (
                        <MenuItem
                            disabled={!locallyAttached}
                            icon={<Unplug />}
                            onClick={() => {
                                actions.onDetach?.(session.id);
                            }}
                        >
                            Detach
                        </MenuItem>
                    )}
                    {actions.onRename === undefined ? null : (
                        <MenuItem
                            icon={<Pencil />}
                            onClick={() => {
                                actions.onRename?.(session.id);
                            }}
                        >
                            Rename
                        </MenuItem>
                    )}
                    {actions.onClone === undefined ? null : (
                        <MenuItem
                            icon={<CopyPlus />}
                            onClick={() => {
                                actions.onClone?.(session.id);
                            }}
                        >
                            Clone
                        </MenuItem>
                    )}
                    {hasRuntimeActions ? <MenuSeparator /> : null}
                    <MenuItem
                        icon={<Copy />}
                        onClick={() => {
                            actions.onCopyId(session.id);
                        }}
                    >
                        Copy session ID
                    </MenuItem>
                </Menu>
            </span>
        </li>
    );
}
