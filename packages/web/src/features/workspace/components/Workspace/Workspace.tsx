import type { SessionId } from "@pivia/protocol";

import {
    createSplitLayout,
    dockExternalData,
    IconButton,
    type SplitAxis,
    SplitLayout,
    splitLayoutPanel,
    type SplitLayoutState,
    type SplitPanelNode,
} from "@components";
import { Columns2, PanelLeft, Rows2, X } from "lucide-react";
import { type DragEventHandler, type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { showError, showInfo } from "@/core/toast";
import { useMediaQuery } from "@/shared/hooks";
import { Clipboard } from "@/shared/utils";

import { useWorkspaceStore } from "../../context";
import { collectKnownCwds, sessionTitle } from "../../store";
import { CreateSessionDialog, type CreateSessionListDirectories } from "../CreateSessionDialog";
import { RenameSessionDialog } from "../RenameSessionDialog";
import { Sidebar } from "../Sidebar";
import { WORKSPACE_NARROW_MEDIA_QUERY, WorkspaceLayout } from "../WorkspaceLayout";
import styles from "./Workspace.module.css";

/** Context passed to {@link WorkspaceProps.renderPanel} for each visible split pane. */
export interface WorkspacePanelRenderContext {
    readonly draggable: boolean;
    readonly focus: () => void;
    readonly focused: boolean;
    readonly headingLevel: 1 | 2;
    readonly onClosePanel?: (() => void) | undefined;
    readonly onCopySessionId: (sessionId: SessionId) => void;
    readonly onDetachSession?: ((sessionId: SessionId) => void) | undefined;
    readonly onDragEnd: DragEventHandler<HTMLElement>;
    readonly onDragStart: DragEventHandler<HTMLElement>;
    readonly onRenameSession?: ((sessionId: SessionId) => void) | undefined;
    readonly onSelectSession: (sessionId: SessionId) => void;
    readonly onToggleSidebar: () => void;
    readonly panelCount: number;
    readonly panelId: string;
    readonly session: null | WorkspacePanelSessionInfo;
    readonly sessionId: null | SessionId;
    readonly showSidebarToggle: boolean;
    readonly sidebarExpanded: boolean;
    readonly sidebarHasPopup: boolean;
}

/** Session identity forwarded into {@link WorkspacePanelRenderContext}. */
export interface WorkspacePanelSessionInfo {
    readonly cwd: string;
    readonly id: SessionId;
    readonly title: string;
}

/** Props for {@link Workspace}. */
export interface WorkspaceProps {
    readonly attachedIds?: ReadonlySet<SessionId> | undefined;
    readonly needsInputIds?: ReadonlySet<SessionId> | undefined;
    readonly nowMs?: number | undefined;
    readonly onAttachSession?: ((sessionId: SessionId) => Promise<void> | void) | undefined;
    readonly onCloneSession?: ((sessionId: SessionId) => Promise<SessionId>) | undefined;
    readonly onCreateSession: (cwd: string) => Promise<SessionId>;
    readonly onDetachSession?: ((sessionId: SessionId) => Promise<void> | void) | undefined;
    readonly onListDirectories: CreateSessionListDirectories;
    readonly onRenameSession?: ((sessionId: SessionId, name: string) => Promise<void>) | undefined;
    readonly onVisibleSessionsChange?: ((sessionIds: ReadonlySet<SessionId>) => void) | undefined;
    /** Optional pane body renderer used by app assembly to mount `SessionPanel`. */
    readonly renderPanel?: ((panel: WorkspacePanelRenderContext) => ReactElement) | undefined;
    /** Subscribes to `session:replaced` transitions so open panes swap to the new session ID. */
    readonly subscribeSessionReplaced?:
        ((listener: (prevSessionId: SessionId, nextSessionId: SessionId) => void) => () => void) | undefined;
}

/**
 * Primary workspace view mounting the responsive {@link Sidebar} and split panel container.
 */
export function Workspace({
    attachedIds,
    needsInputIds,
    nowMs,
    onAttachSession,
    onCloneSession,
    onCreateSession,
    onDetachSession,
    onListDirectories,
    onRenameSession,
    onVisibleSessionsChange,
    renderPanel,
    subscribeSessionReplaced,
}: WorkspaceProps): ReactElement {
    const isNarrow = useMediaQuery(WORKSPACE_NARROW_MEDIA_QUERY);
    const sessions = useWorkspaceStore((state) => state.sessions);

    // Keep the mobile drawer closed on first load while keeping the desktop sidebar open.
    const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [createOpen, setCreateOpen] = useState(false);
    const [creatingFolderCwd, setCreatingFolderCwd] = useState<null | string>(null);
    const [renameTarget, setRenameTarget] = useState<{
        readonly id: SessionId;
        readonly initialName: string;
    } | null>(null);
    const [splitLayout, setSplitLayout] = useState<SplitLayoutState<null | SessionId>>(() =>
        createSplitLayout<null | SessionId>(null, { createId: () => "panel-1" }),
    );

    const visibleSessionIds = useMemo(() => collectPanelSessionIds(splitLayout.root), [splitLayout.root]);

    useEffect(() => {
        onVisibleSessionsChange?.(visibleSessionIds);
    }, [onVisibleSessionsChange, visibleSessionIds]);

    useEffect(() => {
        if (subscribeSessionReplaced === undefined) {
            return undefined;
        }
        return subscribeSessionReplaced((prevSessionId, nextSessionId) => {
            setSplitLayout((prev) => {
                const nextRoot = replaceSessionInNode(prev.root, prevSessionId, nextSessionId);
                return nextRoot === prev.root ? prev : { ...prev, root: nextRoot };
            });
        });
    }, [subscribeSessionReplaced]);

    const sidebarOpen = isNarrow ? drawerOpen : desktopSidebarOpen;
    const setSidebarOpen = isNarrow ? setDrawerOpen : setDesktopSidebarOpen;
    const handleToggleSidebar = useCallback(() => {
        setSidebarOpen((open) => !open);
    }, [setSidebarOpen]);
    const primaryPanelId = firstPanelId(splitLayout.root);
    const focusedPanel = findPanelById(splitLayout.root, splitLayout.focusedPanelId);
    const selectedSessionId = focusedPanel?.data ?? null;

    const sessionInfoById = useMemo(() => {
        const infoById = new Map<SessionId, WorkspacePanelSessionInfo>();
        for (const summary of sessions) {
            infoById.set(summary.id, {
                cwd: summary.cwd,
                id: summary.id,
                title: sessionTitle(summary).title,
            });
        }
        return infoById;
    }, [sessions]);

    const handleSelectSession = useCallback(
        (sessionId: SessionId) => {
            setSplitLayout((prev) => {
                const existing = findPanelBySessionId(prev.root, sessionId);
                if (existing !== null) {
                    return existing.id === prev.focusedPanelId ? prev : { ...prev, focusedPanelId: existing.id };
                }
                return dockExternalData(prev, prev.focusedPanelId, "center", sessionId);
            });
            if (isNarrow) {
                setDrawerOpen(false);
            }
        },
        [isNarrow],
    );

    const handleSplitSession = useCallback((sessionId: SessionId, axis: SplitAxis) => {
        setSplitLayout((prev) => splitLayoutPanel(prev, prev.focusedPanelId, axis, sessionId));
    }, []);

    const handleCopySessionId = useCallback((sessionId: SessionId) => {
        void Clipboard.copy(sessionId)
            .then(() => {
                showInfo({ id: "copy-session-id", title: "Session ID copied" });
            })
            .catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: "copy-session-id-error",
                    title: "Cannot copy session ID",
                });
            });
    }, []);

    const defaultCwd = useMemo(() => collectKnownCwds(sessions)[0], [sessions]);

    const handleNewSession = useCallback(() => {
        if (isNarrow) {
            setDrawerOpen(false);
        }
        setCreateOpen(true);
    }, [isNarrow]);

    const handleCreateSession = useCallback(
        async (cwd: string): Promise<void> => {
            const sessionId = await onCreateSession(cwd);
            handleSelectSession(sessionId);
        },
        [handleSelectSession, onCreateSession],
    );

    const handleNewSessionInFolder = useCallback(
        (cwd: string) => {
            if (creatingFolderCwd !== null) {
                return;
            }
            setCreatingFolderCwd(cwd);
            void onCreateSession(cwd)
                .then((sessionId) => {
                    handleSelectSession(sessionId);
                })
                .catch((error: unknown) => {
                    showError({
                        description: error instanceof Error ? error.message : String(error),
                        id: "create-session-error",
                        title: "Cannot create session",
                    });
                })
                .finally(() => {
                    setCreatingFolderCwd((current) => (current === cwd ? null : current));
                });
        },
        [creatingFolderCwd, handleSelectSession, onCreateSession],
    );

    const handleAttachSession = useCallback(
        (sessionId: SessionId) => {
            if (onAttachSession === undefined) {
                return;
            }
            void Promise.resolve(onAttachSession(sessionId)).catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: "attach-session-error",
                    title: "Cannot attach session",
                });
            });
        },
        [onAttachSession],
    );

    const handleDetachSession = useCallback(
        (sessionId: SessionId) => {
            setSplitLayout((prev) => {
                const nextRoot = clearSessionFromNode(prev.root, sessionId);
                return nextRoot === prev.root ? prev : { ...prev, root: nextRoot };
            });
            if (onDetachSession === undefined) {
                return;
            }
            void Promise.resolve(onDetachSession(sessionId)).catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: "detach-session-error",
                    title: "Cannot detach session",
                });
            });
        },
        [onDetachSession],
    );

    const handleCloneSession = useCallback(
        (sessionId: SessionId) => {
            if (onCloneSession === undefined) {
                return;
            }
            void onCloneSession(sessionId)
                .then((clonedId) => {
                    handleSelectSession(clonedId);
                    showInfo({ id: "clone-session", title: "Session cloned" });
                })
                .catch((error: unknown) => {
                    showError({
                        description: error instanceof Error ? error.message : String(error),
                        id: "clone-session-error",
                        title: "Cannot clone session",
                    });
                });
        },
        [handleSelectSession, onCloneSession],
    );

    const sessionsRef = useRef(sessions);
    useEffect(() => {
        sessionsRef.current = sessions;
    }, [sessions]);

    const handleOpenRename = useCallback((sessionId: SessionId) => {
        const summary = sessionsRef.current.find((entry) => entry.id === sessionId);
        setRenameTarget({
            id: sessionId,
            initialName: summary?.name?.trim() ?? "",
        });
    }, []);

    const handleRenameOpenChange = useCallback((nextOpen: boolean) => {
        if (!nextOpen) {
            setRenameTarget(null);
        }
    }, []);

    const handleRenameSubmit = useCallback(
        async (name: string): Promise<void> => {
            if (renameTarget === null || onRenameSession === undefined) {
                return;
            }
            await onRenameSession(renameTarget.id, name);
        },
        [onRenameSession, renameTarget],
    );

    const sidebar = (
        <Sidebar
            attachedIds={attachedIds}
            creatingFolderCwd={creatingFolderCwd}
            needsInputIds={needsInputIds}
            nowMs={nowMs}
            onAttachSession={onAttachSession === undefined ? undefined : handleAttachSession}
            onCloneSession={onCloneSession === undefined ? undefined : handleCloneSession}
            onCopySessionId={handleCopySessionId}
            onDetachSession={onDetachSession === undefined ? undefined : handleDetachSession}
            onNewSession={handleNewSession}
            onNewSessionInFolder={handleNewSessionInFolder}
            onRenameSession={onRenameSession === undefined ? undefined : handleOpenRename}
            onSelectSession={handleSelectSession}
            onSplitSession={isNarrow ? undefined : handleSplitSession}
            selectedSessionId={selectedSessionId}
        />
    );

    return (
        <>
            <WorkspaceLayout onSidebarOpenChange={setSidebarOpen} sidebar={sidebar} sidebarOpen={sidebarOpen}>
                <SplitLayout
                    layout={splitLayout}
                    onLayoutChange={setSplitLayout}
                    renderPanel={(panel, meta) => {
                        const isPrimaryPanel = panel.id === primaryPanelId;
                        const sessionInfo = panel.data === null ? null : (sessionInfoById.get(panel.data) ?? null);
                        const panelTitle =
                            panel.data === null ? "No session selected" : (sessionInfo?.title ?? panel.data);

                        if (renderPanel !== undefined) {
                            return renderPanel({
                                draggable: meta.dragHandleProps.draggable,
                                focus: meta.focus,
                                focused: meta.focused,
                                headingLevel: isPrimaryPanel ? 1 : 2,
                                onClosePanel: meta.canClose ? meta.close : undefined,
                                onCopySessionId: handleCopySessionId,
                                onDetachSession: onDetachSession === undefined ? undefined : handleDetachSession,
                                onDragEnd: meta.dragHandleProps.onDragEnd,
                                onDragStart: meta.dragHandleProps.onDragStart,
                                onRenameSession: onRenameSession === undefined ? undefined : handleOpenRename,
                                onSelectSession: handleSelectSession,
                                onToggleSidebar: handleToggleSidebar,
                                panelCount: meta.panelCount,
                                panelId: panel.id,
                                session:
                                    panel.data === null
                                        ? null
                                        : (sessionInfo ?? { cwd: "", id: panel.data, title: panel.data }),
                                sessionId: panel.data,
                                showSidebarToggle: isPrimaryPanel,
                                sidebarExpanded: sidebarOpen,
                                sidebarHasPopup: isNarrow,
                            });
                        }

                        const Heading = isPrimaryPanel ? "h1" : "h2";

                        return (
                            <section aria-label={panelTitle} className={styles.panel}>
                                <header className={styles.panelHeader}>
                                    {isPrimaryPanel ? (
                                        <IconButton
                                            aria-expanded={sidebarOpen}
                                            aria-haspopup={isNarrow ? "dialog" : undefined}
                                            label={sidebarOpen ? "Hide sessions" : "Show sessions"}
                                            onClick={handleToggleSidebar}
                                            size="sm"
                                            type="button"
                                        >
                                            <PanelLeft />
                                        </IconButton>
                                    ) : null}
                                    <Heading className={styles.panelTitle}>{panelTitle}</Heading>
                                    <div className={styles.panelActions}>
                                        <IconButton
                                            disabled={!meta.canSplitRow}
                                            label={`Split ${panelTitle} horizontally`}
                                            onClick={() => {
                                                meta.split("horizontal", null);
                                            }}
                                            size="sm"
                                            type="button"
                                        >
                                            <Columns2 />
                                        </IconButton>
                                        <IconButton
                                            disabled={!meta.canSplitColumn}
                                            label={`Split ${panelTitle} vertically`}
                                            onClick={() => {
                                                meta.split("vertical", null);
                                            }}
                                            size="sm"
                                            type="button"
                                        >
                                            <Rows2 />
                                        </IconButton>
                                        {meta.canClose ? (
                                            <IconButton
                                                label={`Close ${panelTitle}`}
                                                onClick={meta.close}
                                                size="sm"
                                                type="button"
                                            >
                                                <X />
                                            </IconButton>
                                        ) : null}
                                    </div>
                                </header>
                                <div className={styles.panelStage}>
                                    <p className={styles.stageTitle}>{panelTitle}</p>
                                    <p className={styles.stageText}>
                                        {panel.data === null
                                            ? "Select a session from the sidebar to preview it here."
                                            : `Selected session: ${panel.data}`}
                                    </p>
                                </div>
                                <div className={styles.composerBand}>
                                    <div className={styles.composerPlaceholder}>Composer placeholder</div>
                                </div>
                            </section>
                        );
                    }}
                />
            </WorkspaceLayout>

            <CreateSessionDialog
                defaultCwd={defaultCwd}
                narrow={isNarrow}
                onCreate={handleCreateSession}
                onListDirectories={onListDirectories}
                onOpenChange={setCreateOpen}
                open={createOpen}
            />

            <RenameSessionDialog
                initialName={renameTarget?.initialName ?? ""}
                onOpenChange={handleRenameOpenChange}
                onSubmit={handleRenameSubmit}
                open={renameTarget !== null}
            />
        </>
    );
}

function clearSessionFromNode(
    node: SplitLayoutState<null | SessionId>["root"],
    sessionId: SessionId,
): SplitLayoutState<null | SessionId>["root"] {
    if (node.kind === "panel") {
        return node.data === sessionId ? { ...node, data: null } : node;
    }
    const first = clearSessionFromNode(node.first, sessionId);
    const second = clearSessionFromNode(node.second, sessionId);
    return first === node.first && second === node.second ? node : { ...node, first, second };
}

function collectPanelSessionIds(
    node: SplitLayoutState<null | SessionId>["root"],
    out = new Set<SessionId>(),
): Set<SessionId> {
    if (node.kind === "panel") {
        if (node.data !== null) {
            out.add(node.data);
        }
        return out;
    }
    collectPanelSessionIds(node.first, out);
    collectPanelSessionIds(node.second, out);
    return out;
}

function findPanelById<TData>(node: SplitLayoutState<TData>["root"], panelId: string): null | SplitPanelNode<TData> {
    if (node.kind === "panel") {
        return node.id === panelId ? node : null;
    }
    return findPanelById(node.first, panelId) ?? findPanelById(node.second, panelId);
}

function findPanelBySessionId(
    node: SplitLayoutState<null | SessionId>["root"],
    sessionId: SessionId,
): null | SplitPanelNode<null | SessionId> {
    if (node.kind === "panel") {
        return node.data === sessionId ? node : null;
    }
    return findPanelBySessionId(node.first, sessionId) ?? findPanelBySessionId(node.second, sessionId);
}

function firstPanelId<TData>(node: SplitLayoutState<TData>["root"]): SplitPanelNode<TData>["id"] {
    return node.kind === "panel" ? node.id : firstPanelId(node.first);
}

function replaceSessionInNode(
    node: SplitLayoutState<null | SessionId>["root"],
    prevSessionId: SessionId,
    nextSessionId: SessionId,
): SplitLayoutState<null | SessionId>["root"] {
    if (node.kind === "panel") {
        return node.data === prevSessionId ? { ...node, data: nextSessionId } : node;
    }
    const first = replaceSessionInNode(node.first, prevSessionId, nextSessionId);
    const second = replaceSessionInNode(node.second, prevSessionId, nextSessionId);
    return first === node.first && second === node.second ? node : { ...node, first, second };
}
