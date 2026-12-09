import type { SessionId } from "@pivia/protocol";

import { type ReactElement, useCallback, useEffect, useMemo, useState } from "react";

import { ConnectGate, type ConnectionStatus, useConnectionStore, useConnectionStoreApi } from "@/features/connection";
import { SessionPanel, type SessionPanelHeaderProps, useSessionPool, useSessionPoolIndex } from "@/features/session";
import { Workspace, type WorkspacePanelRenderContext } from "@/features/workspace";
import { startViewTransition } from "@/shared/utils/view-transition";

import { useAppRuntime } from "./providers";

/** Top-level connection gate and host-scoped workspace shell. */
export function App(): ReactElement {
    const connectionStore = useConnectionStoreApi();
    const [status, setStatus] = useState<ConnectionStatus>(() => connectionStore.getState().status);

    useEffect(() => {
        return connectionStore.subscribe(
            (state) => state.status,
            (nextStatus, prevStatus) => {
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
    }, [connectionStore]);

    if (status.phase !== "connected") {
        return <ConnectGate />;
    }

    return <WorkspaceBridge key={status.hostId} />;
}

function WorkspaceBridge(): ReactElement {
    const { client } = useAppRuntime();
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
                const nextSessionId = await pool.branchSession(sessionId, { entryId, position });
                selectSession(nextSessionId);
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
        [pool],
    );

    const handleDetachSession = useCallback(
        (sessionId: SessionId) => {
            pool.detach(sessionId);
        },
        [pool],
    );

    const handleCloneSession = useCallback((sessionId: SessionId) => pool.branchSession(sessionId), [pool]);

    const handleListDirectories = useCallback(
        (path?: string, requestOptions?: { readonly signal?: AbortSignal | undefined }) =>
            client.listDirectories(path, requestOptions),
        [client],
    );

    const renderSessionPanel = useCallback(
        (panel: WorkspacePanelRenderContext) => (
            <WorkspaceSessionPanel
                branchPending={panel.sessionId !== null && branchPendingIds.has(panel.sessionId)}
                onBranchSession={handleBranchSession}
                onReattachSession={pool.reattachSession}
                onRetryAttach={pool.reattachSession}
                panel={panel}
                socketConnected={socketStatus === "open"}
            />
        ),
        [branchPendingIds, handleBranchSession, pool.reattachSession, socketStatus],
    );

    return (
        <Workspace
            attachedIds={attachedIds}
            needsInputIds={needsInputIds}
            onAttachSession={handleAttachSession}
            onCloneSession={handleCloneSession}
            onCreateSession={pool.createSession}
            onDetachSession={handleDetachSession}
            onListDirectories={handleListDirectories}
            onRenameSession={pool.renameSession}
            renderPanel={renderSessionPanel}
            subscribeSessionReplaced={pool.subscribeReplaced}
        />
    );
}

function WorkspaceSessionPanel({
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
    readonly onRetryAttach: (sessionId: SessionId) => Promise<void>;
    readonly panel: WorkspacePanelRenderContext;
    readonly socketConnected: boolean;
}): ReactElement {
    const { focus, header: baseHeader, onSelectSession, sessionId } = panel;

    const header = useMemo<SessionPanelHeaderProps>(
        () => ({ ...baseHeader, onReattachSession }),
        [baseHeader, onReattachSession],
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
            onFocus={focus}
            onRetryAttach={onRetryAttach}
            sessionId={sessionId}
            socketConnected={socketConnected}
        />
    );
}
