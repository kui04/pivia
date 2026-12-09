import type { SessionId } from "@pivia/protocol";

import {
    createSplitLayout,
    dockExternalData,
    findLayoutPanel,
    findLayoutPanelBy,
    firstLayoutPanelId,
    focusLayoutPanel,
    mapLayoutPanelData,
    type SplitAxis,
    SplitLayout,
    splitLayoutPanel,
    type SplitLayoutState,
} from "@components";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PanelHeaderChromeProps, PanelSessionInfo } from "@/shared/types";

import { showError, showInfo } from "@/core/toast";
import { useMediaQuery } from "@/shared/hooks";
import { Clipboard } from "@/shared/utils";

import { useWorkspaceStore } from "../../context";
import { collectKnownCwds, sessionTitle } from "../../store";
import { CreateSessionDialog, type CreateSessionListDirectories } from "../CreateSessionDialog";
import { RenameSessionDialog } from "../RenameSessionDialog";
import { Sidebar } from "../Sidebar";
import { WORKSPACE_NARROW_MEDIA_QUERY, WorkspaceLayout } from "../WorkspaceLayout";

/** Context passed to {@link WorkspaceProps.renderPanel} for each visible split panel. */
export interface WorkspacePanelRenderContext {
    readonly focus: () => void;
    readonly header: PanelHeaderChromeProps;
    readonly onSelectSession: (sessionId: SessionId) => void;
    readonly panelId: string;
    readonly sessionId: null | SessionId;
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
    /** Panel body renderer used to mount each visible split panel. */
    readonly renderPanel: (panel: WorkspacePanelRenderContext) => ReactElement;
    /** Subscribes to `session:replaced` transitions so open panels swap to the new session ID. */
    readonly subscribeSessionReplaced?:
        ((listener: (prevSessionId: SessionId, nextSessionId: SessionId) => void) => () => void) | undefined;
}

/** Session identity forwarded into {@link WorkspacePanelRenderContext}. */
type WorkspacePanelSessionInfo = PanelSessionInfo;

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

    useEffect(() => {
        if (subscribeSessionReplaced === undefined) {
            return undefined;
        }
        return subscribeSessionReplaced((prevSessionId, nextSessionId) => {
            setSplitLayout((prev) =>
                mapLayoutPanelData(prev, (data) => (data === prevSessionId ? nextSessionId : data)),
            );
        });
    }, [subscribeSessionReplaced]);

    const sidebarOpen = isNarrow ? drawerOpen : desktopSidebarOpen;
    const setSidebarOpen = isNarrow ? setDrawerOpen : setDesktopSidebarOpen;
    const handleToggleSidebar = useCallback(() => {
        setSidebarOpen((open) => !open);
    }, [setSidebarOpen]);
    const primaryPanelId = firstLayoutPanelId(splitLayout.root);
    const focusedPanel = findLayoutPanel(splitLayout.root, splitLayout.focusedPanelId);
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
                const existing = findLayoutPanelBy(prev.root, (panel) => panel.data === sessionId);
                if (existing !== null) {
                    return focusLayoutPanel(prev, existing.id);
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
            .catch(reportFailure("copy-session-id-error", "Cannot copy session ID"));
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
                .catch(reportFailure("create-session-error", "Cannot create session"))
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
            void Promise.resolve(onAttachSession(sessionId)).catch(
                reportFailure("attach-session-error", "Cannot attach session"),
            );
        },
        [onAttachSession],
    );

    const handleDetachSession = useCallback(
        (sessionId: SessionId) => {
            setSplitLayout((prev) => mapLayoutPanelData(prev, (data) => (data === sessionId ? null : data)));
            if (onDetachSession === undefined) {
                return;
            }
            void Promise.resolve(onDetachSession(sessionId)).catch(
                reportFailure("detach-session-error", "Cannot detach session"),
            );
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
                .catch(reportFailure("clone-session-error", "Cannot clone session"));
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

                        return renderPanel({
                            focus: meta.focus,
                            header: {
                                draggable: meta.dragHandleProps.draggable,
                                focused: meta.focused,
                                headingLevel: isPrimaryPanel ? 1 : 2,
                                onClosePanel: meta.canClose ? meta.close : undefined,
                                onCopySessionId: handleCopySessionId,
                                onDetachSession: onDetachSession === undefined ? undefined : handleDetachSession,
                                onDragEnd: meta.dragHandleProps.onDragEnd,
                                onDragStart: meta.dragHandleProps.onDragStart,
                                onRenameSession: onRenameSession === undefined ? undefined : handleOpenRename,
                                onToggleSidebar: handleToggleSidebar,
                                panelCount: meta.panelCount,
                                session:
                                    panel.data === null
                                        ? null
                                        : (sessionInfo ?? { cwd: "", id: panel.data, title: panel.data }),
                                showSidebarToggle: isPrimaryPanel,
                                sidebarExpanded: sidebarOpen,
                                sidebarHasPopup: isNarrow,
                            },
                            onSelectSession: handleSelectSession,
                            panelId: panel.id,
                            sessionId: panel.data,
                        });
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

/** Report one failed workspace action through the toast stack. */
function reportFailure(id: string, title: string): (cause: unknown) => void {
    return (cause) => {
        showError({ description: cause instanceof Error ? cause.message : String(cause), id, title });
    };
}
