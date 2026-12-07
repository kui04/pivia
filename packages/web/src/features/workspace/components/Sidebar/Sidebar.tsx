import type { SessionId } from "@pivia/protocol";

import { Button, Icon, IconButton, Input, ScrollArea, type SplitAxis, VisuallyHidden } from "@components";
import { Pin, Plus, Search, Settings, X } from "lucide-react";
import { type DragEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useMediaQuery, useNow } from "@/shared/hooks";
import { cn } from "@/shared/utils";

import { useWorkspaceActions, useWorkspaceStore } from "../../context";
import { buildSidebarModel } from "../../store";
import { FolderSection } from "../FolderSection";
import { SessionRow, type SessionRowActions } from "../SessionRow";
import styles from "./Sidebar.module.css";

const EMPTY_PINS: readonly SessionId[] = [];
const SKELETON_WIDTHS = ["72%", "54%", "64%", "46%", "58%"] as const;
const SKELETON_GROUPS = Array.from({ length: 10 }, (_, id) => {
    const shift = id % SKELETON_WIDTHS.length;
    return { id, widths: [...SKELETON_WIDTHS.slice(shift), ...SKELETON_WIDTHS.slice(0, shift)] };
});

/** Props for {@link Sidebar}. */
export interface SidebarProps {
    readonly attachedIds?: ReadonlySet<SessionId> | undefined;
    readonly canSplitColumn?: boolean | undefined;
    readonly canSplitRow?: boolean | undefined;
    readonly creatingFolderCwd?: null | string | undefined;
    readonly needsInputIds?: ReadonlySet<SessionId> | undefined;
    /** Optional fixed clock override for deterministic tests and Storybook snapshots. */
    readonly nowMs?: number | undefined;
    readonly onAttachSession?: ((id: SessionId) => void) | undefined;
    readonly onCloneSession?: ((id: SessionId) => void) | undefined;
    readonly onCopySessionId: (id: SessionId) => void;
    readonly onDetachSession?: ((id: SessionId) => void) | undefined;
    readonly onNewSession: () => void;
    readonly onNewSessionInFolder?: ((cwd: string) => void) | undefined;
    readonly onOpenSettings?: (() => void) | undefined;
    readonly onRenameSession?: ((id: SessionId) => void) | undefined;
    readonly onSelectSession: (id: SessionId) => void;
    readonly onSessionDragEnd?: (() => void) | undefined;
    readonly onSessionDragStart?: ((id: SessionId, title: string, event: DragEvent<HTMLElement>) => void) | undefined;
    readonly onSplitSession?: ((id: SessionId, axis: SplitAxis) => void) | undefined;
    readonly selectedSessionId?: null | SessionId | undefined;
}

/**
 * Workspace session sidebar connected to {@link WorkspaceProvider}: primary actions (`New session`,
 * inline `Search`, `Settings`), `Pinned` group, collapsible directory sections, and loading skeleton.
 */
export function Sidebar({
    attachedIds,
    canSplitColumn,
    canSplitRow,
    creatingFolderCwd = null,
    needsInputIds,
    nowMs: nowMsOverride,
    onAttachSession,
    onCloneSession,
    onCopySessionId,
    onDetachSession,
    onNewSession,
    onNewSessionInFolder,
    onOpenSettings,
    onRenameSession,
    onSelectSession,
    onSessionDragEnd,
    onSessionDragStart,
    onSplitSession,
    selectedSessionId = null,
}: SidebarProps): ReactElement {
    const hostId = useWorkspaceStore((state) => state.hostId);
    const sessions = useWorkspaceStore((state) => state.sessions);
    const pinsByHost = useWorkspaceStore((state) => state.pinsByHost);
    const collapsedFolders = useWorkspaceStore((state) => state.collapsedFolders);
    const query = useWorkspaceStore((state) => state.query);
    const sync = useWorkspaceStore((state) => state.sync);
    const workspaceActions = useWorkspaceActions();

    const liveNowMs = useNow(nowMsOverride === undefined ? 30_000 : null);
    const nowMs = nowMsOverride ?? liveNowMs;
    const hoverless = useMediaQuery("(hover: none)");

    const [searching, setSearching] = useState(false);
    const searchActionRef = useRef<HTMLButtonElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const pinnedTitleId = useId();

    const pins = hostId === null ? EMPTY_PINS : (pinsByHost[hostId] ?? EMPTY_PINS);
    const model = useMemo(
        () =>
            buildSidebarModel({
                collapsedFolders,
                pins,
                query,
                selectedId: selectedSessionId,
                sessions,
            }),
        [collapsedFolders, pins, query, selectedSessionId, sessions],
    );

    const rowActions = useMemo<SessionRowActions>(
        () => ({
            onAttach: onAttachSession,
            onClone: onCloneSession,
            onCopyId: onCopySessionId,
            onDetach: onDetachSession,
            onDragEnd: onSessionDragEnd,
            onDragStart: onSessionDragStart,
            onRename: onRenameSession,
            onSelect: onSelectSession,
            onSplit: onSplitSession,
            onTogglePin: (sessionId) => {
                if (hostId !== null) {
                    workspaceActions.togglePin(hostId, sessionId);
                }
            },
        }),
        [
            hostId,
            onAttachSession,
            onCloneSession,
            onCopySessionId,
            onDetachSession,
            onRenameSession,
            onSelectSession,
            onSessionDragEnd,
            onSessionDragStart,
            onSplitSession,
            workspaceActions,
        ],
    );

    const showSkeleton = model.total === 0 && sync.kind === "idle";
    const hasRows = model.pinned.length > 0 || model.folders.length > 0;
    const filtering = query.trim() !== "";

    const closeSearch = (): void => {
        setSearching(false);
        workspaceActions.setQuery("");
    };

    const restoreSearchFocus = (): void => {
        requestAnimationFrame(() => {
            if (document.activeElement === null || document.activeElement === document.body) {
                searchActionRef.current?.focus();
            }
        });
    };

    return (
        <div className={styles.root}>
            <div className={styles.actions}>
                <Button
                    className={cn(styles.action, styles.newSession)}
                    onClick={onNewSession}
                    type="button"
                    variant="secondary"
                >
                    <Icon className={styles.flushIcon}>
                        <Plus />
                    </Icon>
                    New session
                </Button>
                <div className={styles.searchSlot} data-searching={searching}>
                    <Button
                        aria-hidden={searching || undefined}
                        className={cn(styles.action, styles.searchTrigger)}
                        data-searching={searching}
                        inert={searching}
                        onClick={() => {
                            flushSync(() => {
                                setSearching(true);
                            });
                            searchInputRef.current?.focus();
                        }}
                        ref={searchActionRef}
                        type="button"
                        variant="ghost"
                    >
                        <Icon className={styles.flushIcon}>
                            <Search />
                        </Icon>
                        Search
                    </Button>
                    <search
                        aria-hidden={!searching || undefined}
                        aria-label="Search sessions"
                        className={styles.search}
                        inert={!searching}
                    >
                        <Icon className={styles.flushIcon}>
                            <Search />
                        </Icon>
                        <Input
                            aria-label="Search sessions"
                            autoCapitalize="none"
                            autoCorrect="off"
                            className={styles.searchInput}
                            onBlur={(event) => {
                                if (event.currentTarget.value.trim() !== "") {
                                    return;
                                }
                                closeSearch();
                                restoreSearchFocus();
                            }}
                            onChange={(event) => {
                                workspaceActions.setQuery(event.currentTarget.value);
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                    event.stopPropagation();
                                    closeSearch();
                                    restoreSearchFocus();
                                }
                            }}
                            placeholder="Search sessions"
                            ref={searchInputRef}
                            spellCheck={false}
                            type="search"
                            value={query}
                        />
                        <IconButton
                            className={styles.searchClose}
                            label="Close search"
                            onClick={() => {
                                closeSearch();
                                restoreSearchFocus();
                            }}
                            onMouseDown={(event) => {
                                event.preventDefault();
                            }}
                            size="sm"
                            type="button"
                        >
                            <X />
                        </IconButton>
                    </search>
                </div>
                <Button
                    className={styles.action}
                    disabled={onOpenSettings === undefined}
                    onClick={onOpenSettings}
                    type="button"
                    variant="ghost"
                >
                    <Icon className={styles.flushIcon}>
                        <Settings />
                    </Icon>
                    Settings
                </Button>
            </div>

            <div className={styles.listHeader}>
                <p className={styles.listTitle}>Sessions</p>
            </div>

            {showSkeleton ? (
                <LoadingRows label="Loading sessions" />
            ) : (
                <ScrollArea
                    className={styles.scroll}
                    contentClassName={styles.content}
                    label="Session list"
                    viewportClassName={styles.viewport}
                >
                    {!hasRows && filtering ? (
                        <p className={styles.empty}>No session matches “{query.trim()}”.</p>
                    ) : !hasRows ? (
                        <p className={styles.empty}>No sessions yet. Create one to start.</p>
                    ) : (
                        <>
                            {model.pinned.length === 0 ? null : (
                                <section aria-labelledby={pinnedTitleId} className={styles.group}>
                                    <h2 className={styles.groupTitle} id={pinnedTitleId}>
                                        <Icon className={styles.flushIcon}>
                                            <Pin />
                                        </Icon>
                                        Pinned
                                    </h2>
                                    <ul className={styles.list}>
                                        {model.pinned.map((session) => (
                                            <SessionRow
                                                actions={rowActions}
                                                canSplitColumn={canSplitColumn}
                                                canSplitRow={canSplitRow}
                                                hoverless={hoverless}
                                                key={session.id}
                                                locallyAttached={attachedIds?.has(session.id) ?? false}
                                                needsInput={needsInputIds?.has(session.id) ?? false}
                                                nowMs={nowMs}
                                                session={session}
                                            />
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {model.folders.map((folder) => (
                                <FolderSection
                                    attachedIds={attachedIds}
                                    canSplitColumn={canSplitColumn}
                                    canSplitRow={canSplitRow}
                                    collapsible={!filtering}
                                    createDisabled={creatingFolderCwd !== null}
                                    creating={creatingFolderCwd === folder.cwd}
                                    folder={folder}
                                    headingLevel={2}
                                    hoverless={hoverless}
                                    key={folder.cwd}
                                    needsInputIds={needsInputIds}
                                    nowMs={nowMs}
                                    onNewSession={onNewSessionInFolder}
                                    onToggle={() => {
                                        workspaceActions.toggleFolder(folder.cwd);
                                    }}
                                    rowActions={rowActions}
                                />
                            ))}
                        </>
                    )}
                </ScrollArea>
            )}
        </div>
    );
}

function LoadingRows({ label }: { readonly label: string }): ReactElement {
    return (
        <>
            <VisuallyHidden as="p" role="status">
                {label}
            </VisuallyHidden>
            <div aria-hidden="true" className={styles.skeleton}>
                {SKELETON_GROUPS.map(({ id, widths }) => (
                    <div className={styles.skeletonGroup} key={id}>
                        {widths.map((width, row) => (
                            <div
                                className={styles.skeletonRow}
                                data-kind={row === 0 ? "folder" : "session"}
                                key={width}
                            >
                                {row === 0 ? <span className={styles.skeletonIcon} /> : null}
                                <span className={styles.skeletonBar} style={{ inlineSize: width }} />
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </>
    );
}
