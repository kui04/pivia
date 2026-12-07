import type { SessionId } from "@pivia/protocol";

import { type ReactElement, useCallback, useEffect, useMemo, useState } from "react";

import { showError, showWarning, toastManager } from "@/core/toast";
import {
    ConnectGate,
    type ConnectionFailure,
    type ConnectionStatus,
    useConnectionActions,
    useConnectionStore,
    useConnectionStoreApi,
} from "@/features/connection";
import {
    type SessionData,
    SessionPanel,
    type SessionPanelHeaderProps,
    SessionPoolProvider,
    type SessionStore,
    useSessionPool,
    useSessionPoolIndex,
} from "@/features/session";
import { Workspace, type WorkspacePanelRenderContext, WorkspaceProvider } from "@/features/workspace";
import { startViewTransition } from "@/shared/utils/view-transition";

import { useAppServices } from "./providers";

const CONNECTION_ERROR_TOAST_ID = "connection-error";
const SOCKET_DISCONNECT_TOAST_ID = "socket-disconnected";

/** Top-level connection gate and host-scoped workspace shell. */
export function App(): ReactElement {
    const services = useAppServices();
    const actions = useConnectionActions();
    const connectionStore = useConnectionStoreApi();
    const [status, setStatus] = useState<ConnectionStatus>(() => connectionStore.getState().status);

    useEffect(() => {
        return connectionStore.subscribe(
            (state) => state.status,
            (nextStatus, prevStatus) => {
                syncConnectionToasts(prevStatus, nextStatus, actions.reconnectSocket);

                const crossesSessionBoundary =
                    (prevStatus.phase === "connected") !== (nextStatus.phase === "connected");
                if (!crossesSessionBoundary) {
                    setStatus(nextStatus);
                    return;
                }
                // Read the latest status inside the async view-transition callback so an earlier phase
                // transition never overwrites a newer `socketStatus` (such as `"open"`).
                startViewTransition(() => {
                    setStatus(connectionStore.getState().status);
                });
            },
        );
    }, [actions.reconnectSocket, connectionStore]);

    if (status.phase !== "connected") {
        return <ConnectGate />;
    }

    return (
        <WorkspaceProvider
            bindPinnedSessions={services.bindPinnedSessions}
            cache={services.cache.catalog}
            client={services.client}
            hostId={status.hostId}
            key={status.hostId}
        >
            <SessionPoolProvider cache={services.cache.sessions} client={services.client} hostId={status.hostId}>
                <WorkspaceBridge />
            </SessionPoolProvider>
        </WorkspaceProvider>
    );
}

function formatFailure(failure: ConnectionFailure): string {
    if (failure.retryAfterSeconds !== undefined) {
        return `${failure.message} Try again in ${failure.retryAfterSeconds}s.`;
    }
    return failure.message;
}

function syncConnectionToasts(
    prevStatus: ConnectionStatus,
    nextStatus: ConnectionStatus,
    onReconnect: () => void,
): void {
    const prevFailure = prevStatus.phase === "idle" ? prevStatus.failure : undefined;
    const nextFailure = nextStatus.phase === "idle" ? nextStatus.failure : undefined;

    if (nextFailure !== undefined && nextFailure !== prevFailure) {
        showError({
            description: formatFailure(nextFailure),
            id: CONNECTION_ERROR_TOAST_ID,
            title: nextFailure.field === "password" ? "Authentication failed" : "Connection failed",
        });
    } else if (prevFailure !== undefined && nextFailure === undefined) {
        toastManager.close(CONNECTION_ERROR_TOAST_ID);
    }

    if (nextStatus.phase !== "connected") {
        toastManager.close(SOCKET_DISCONNECT_TOAST_ID);
        return;
    }

    if (nextStatus.socketStatus === "open" || nextStatus.socketStatus === "connecting") {
        toastManager.close(SOCKET_DISCONNECT_TOAST_ID);
        return;
    }

    // Keep the user inside the workspace on sudden WebSocket drops and offer manual reconnect.
    if (
        prevStatus.phase === "connected" &&
        (nextStatus.socketStatus === "reconnecting" ||
            prevStatus.socketStatus === "open" ||
            prevStatus.socketStatus === "connecting" ||
            prevStatus.socketStatus === "reconnecting")
    ) {
        showWarning({
            action: {
                label: "Reconnect",
                onClick: onReconnect,
            },
            description:
                nextStatus.socketStatus === "reconnecting"
                    ? "Lost connection to host. Retrying automatically."
                    : "Lost connection to host.",
            id: SOCKET_DISCONNECT_TOAST_ID,
            title: "Connection interrupted",
        });
    }
}

async function waitForPooledAttachment(store: SessionStore): Promise<SessionData["attachment"]> {
    const initial = store.store.getState().attachment;
    if (initial.kind !== "hydrating" && initial.kind !== "attaching") {
        return initial;
    }
    return new Promise((resolve) => {
        const unsubscribe = store.store.subscribe(
            (state) => state.attachment,
            (attachment) => {
                if (attachment.kind !== "hydrating" && attachment.kind !== "attaching") {
                    unsubscribe();
                    resolve(attachment);
                }
            },
        );
        const current = store.store.getState().attachment;
        if (current.kind !== "hydrating" && current.kind !== "attaching") {
            unsubscribe();
            resolve(current);
        }
    });
}

function WorkspaceBridge(): ReactElement {
    const services = useAppServices();
    const pool = useSessionPool();
    const socketStatus = useConnectionStore((state) =>
        state.status.phase === "connected" ? state.status.socketStatus : "closed",
    );
    const attachedIdList = useSessionPoolIndex((state) => state.attachedIds);
    const pendingUiIdList = useSessionPoolIndex((state) => state.pendingUiIds);
    const [branchPendingIds, setBranchPendingIds] = useState<ReadonlySet<SessionId>>(() => new Set());

    const attachedIds = useMemo(() => new Set(attachedIdList), [attachedIdList]);
    const needsInputIds = useMemo(() => new Set(pendingUiIdList), [pendingUiIdList]);

    const handleAttachSession = useCallback(
        (sessionId: SessionId) => {
            pool.attach(sessionId);
        },
        [pool],
    );

    const handleBranchSession = useCallback(
        async (
            sessionId: SessionId,
            entryId: string,
            position: "at" | "before",
            selectSession: (nextSessionId: SessionId) => void,
        ): Promise<void> => {
            setBranchPendingIds((prev) => {
                const next = new Set(prev);
                next.add(sessionId);
                return next;
            });
            try {
                const response = await services.client.branchSession(sessionId, { entryId, position });
                const nextStore = pool.attach(response.sessionId);
                if (response.selectedText !== null && response.selectedText.length > 0) {
                    nextStore.actions.setEditorText(response.selectedText);
                }
                selectSession(response.sessionId);
            } finally {
                setBranchPendingIds((prev) => {
                    if (!prev.has(sessionId)) {
                        return prev;
                    }
                    const next = new Set(prev);
                    next.delete(sessionId);
                    return next;
                });
            }
        },
        [pool, services.client],
    );

    const handleDetachSession = useCallback(
        (sessionId: SessionId) => {
            pool.detach(sessionId);
        },
        [pool],
    );

    const handleReattachSession = useCallback(
        async (sessionId: SessionId): Promise<void> => {
            pool.detach(sessionId);
            const nextStore = pool.attach(sessionId);
            const attachment = await waitForPooledAttachment(nextStore);
            if (attachment.kind === "error") {
                throw new Error(attachment.message);
            }
        },
        [pool],
    );

    const handleRetryAttach = useCallback(
        (sessionId: SessionId) => {
            pool.detach(sessionId);
            pool.attach(sessionId);
        },
        [pool],
    );

    const handleCloneSession = useCallback(
        async (sessionId: SessionId) => {
            const response = await services.client.branchSession(sessionId);
            return response.sessionId;
        },
        [services.client],
    );

    const handleCreateSession = useCallback(
        async (cwd: string) => {
            const response = await services.client.createSession(cwd);
            pool.attachCreated(response.snapshot);
            return response.snapshot.sessionId;
        },
        [pool, services.client],
    );

    const handleListDirectories = useCallback(
        (path?: string, requestOptions?: { readonly signal?: AbortSignal | undefined }) =>
            services.client.listDirectories(path, requestOptions),
        [services.client],
    );

    const handleRenameSession = useCallback(
        async (sessionId: SessionId, name: string) => {
            const existing = pool.getStore(sessionId);
            if (existing !== null) {
                const attachment = await waitForPooledAttachment(existing);
                if (attachment.kind === "attached") {
                    await existing.actions.sendCommand({ name, type: "set_session_name" });
                    return;
                }
            }
            // Server requires an attached slot for `session:command`; attach transiently when unpooled or inactive.
            await services.client.attachSession(sessionId);
            try {
                await services.client.sendSessionCommand(sessionId, { name, type: "set_session_name" });
            } finally {
                const activeKind = pool.getStore(sessionId)?.store.getState().attachment.kind;
                if (activeKind !== "attached" && activeKind !== "attaching" && activeKind !== "hydrating") {
                    void services.client.detachSession(sessionId).catch(() => {});
                }
            }
        },
        [pool, services.client],
    );

    const handleVisibleSessionsChange = useCallback(
        (sessionIds: ReadonlySet<SessionId>) => {
            pool.setVisibleSessions(sessionIds);
        },
        [pool],
    );

    const renderSessionPanel = useCallback(
        (panel: WorkspacePanelRenderContext) => (
            <WorkspaceSessionPane
                branchPending={panel.sessionId !== null && branchPendingIds.has(panel.sessionId)}
                onBranchSession={handleBranchSession}
                onReattachSession={handleReattachSession}
                onRetryAttach={handleRetryAttach}
                panel={panel}
                socketConnected={socketStatus === "open"}
            />
        ),
        [branchPendingIds, handleBranchSession, handleReattachSession, handleRetryAttach, socketStatus],
    );

    return (
        <Workspace
            attachedIds={attachedIds}
            needsInputIds={needsInputIds}
            onAttachSession={handleAttachSession}
            onCloneSession={handleCloneSession}
            onCreateSession={handleCreateSession}
            onDetachSession={handleDetachSession}
            onListDirectories={handleListDirectories}
            onRenameSession={handleRenameSession}
            onVisibleSessionsChange={handleVisibleSessionsChange}
            renderPanel={renderSessionPanel}
            subscribeSessionReplaced={pool.subscribeReplaced}
        />
    );
}

function WorkspaceSessionPane({
    branchPending,
    onBranchSession,
    onReattachSession,
    onRetryAttach,
    panel,
    socketConnected,
}: {
    readonly branchPending: boolean;
    readonly onBranchSession: (
        sessionId: SessionId,
        entryId: string,
        position: "at" | "before",
        selectSession: (nextSessionId: SessionId) => void,
    ) => Promise<void>;
    readonly onReattachSession: (sessionId: SessionId) => Promise<void>;
    readonly onRetryAttach: (sessionId: SessionId) => void;
    readonly panel: WorkspacePanelRenderContext;
    readonly socketConnected: boolean;
}): ReactElement {
    const {
        draggable,
        focused,
        headingLevel,
        onClosePanel,
        onCopySessionId,
        onDetachSession,
        onDragEnd,
        onDragStart,
        onRenameSession,
        onSelectSession,
        onToggleSidebar,
        panelCount,
        session,
        sessionId,
        showSidebarToggle,
        sidebarExpanded,
        sidebarHasPopup,
    } = panel;

    const header = useMemo<SessionPanelHeaderProps>(
        () => ({
            draggable,
            focused,
            headingLevel,
            onClosePanel,
            onCopySessionId,
            onDetachSession,
            onDragEnd,
            onDragStart,
            onReattachSession,
            onRenameSession,
            onToggleSidebar,
            panelCount,
            session,
            showSidebarToggle,
            sidebarExpanded,
            sidebarHasPopup,
        }),
        [
            draggable,
            focused,
            headingLevel,
            onClosePanel,
            onCopySessionId,
            onDetachSession,
            onDragEnd,
            onDragStart,
            onReattachSession,
            onRenameSession,
            onToggleSidebar,
            panelCount,
            session,
            showSidebarToggle,
            sidebarExpanded,
            sidebarHasPopup,
        ],
    );

    const handleBranch = useCallback(
        (entryId: string, position: "at" | "before") => {
            if (sessionId === null) {
                return undefined;
            }
            return onBranchSession(sessionId, entryId, position, onSelectSession);
        },
        [onBranchSession, onSelectSession, sessionId],
    );

    return (
        <SessionPanel
            branchPending={branchPending}
            header={header}
            onBranchSession={sessionId === null ? undefined : handleBranch}
            onFocus={panel.focus}
            onRetryAttach={onRetryAttach}
            sessionId={sessionId}
            socketConnected={socketConnected}
        />
    );
}
