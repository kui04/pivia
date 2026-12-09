import type { HostId } from "@pivia/protocol";
import type { StateStorage } from "zustand/middleware";

import { createPiviaClient, type PiviaClient, type PiviaClientOptions } from "@/core/api";
import { AppCache, type PinnedSessionKey } from "@/core/cache";
import { showError, showWarning, toastManager } from "@/core/toast";
import {
    type ConnectionFailure,
    type ConnectionStatus,
    type ConnectionStore,
    createConnectionStore,
} from "@/features/connection";
import { createSessionPool, type SessionPool } from "@/features/session";
import { createWorkspaceStore, type PinsByHost, type WorkspaceStore } from "@/features/workspace";

/** Standalone non-React runtime holding app-wide infrastructure and singleton domain stores. */
export interface AppRuntime {
    readonly cache: AppCache;
    readonly client: PiviaClient;
    readonly connection: ConnectionStore;
    readonly dispose: () => void;
    readonly sessionPool: SessionPool;
    readonly workspace: WorkspaceStore;
}

/** Optional overrides for constructing an isolated {@link AppRuntime} in tests and stories. */
export interface AppRuntimeOptions {
    readonly autoRestore?: boolean | undefined;
    readonly cache?: AppCache | undefined;
    readonly connectionStorage?: StateStorage | undefined;
    readonly connectionStorageKey?: string | undefined;
    readonly fetchImpl?: typeof fetch | undefined;
    readonly nowMs?: (() => number) | undefined;
    readonly workspaceStorage?: StateStorage | undefined;
    readonly workspaceStorageKey?: string | undefined;
    readonly wsOptions?: PiviaClientOptions["wsOptions"] | undefined;
}

const CONNECTION_ERROR_TOAST_ID = "connection-error";
const SOCKET_DISCONNECT_TOAST_ID = "socket-disconnected";

let defaultRuntime: AppRuntime | null = null;

/**
 * Create the application's standalone non-React runtime (`PiviaClient`, `AppCache`,
 * `ConnectionStore`, `WorkspaceStore`, and `SessionPool`) and wire all transport and
 * host-lifecycle subscriptions outside React.
 */
export function createAppRuntime(options: AppRuntimeOptions = {}): AppRuntime {
    // Late-initialized references are only read inside lazy callbacks after construction finishes.
    let connectionRef: ConnectionStore | null = null;
    let workspaceRef: null | WorkspaceStore = null;

    const client = createPiviaClient({
        fetchImpl: options.fetchImpl,
        getHost: () => {
            const status = connectionRef?.store.getState().status;
            return status === undefined || status.phase === "idle" ? undefined : status.host;
        },
        getToken: () => {
            const status = connectionRef?.store.getState().status;
            return status?.phase === "connected" && status.auth.kind === "token" ? status.auth.token : undefined;
        },
        onUnauthorized: () => {
            connectionRef?.actions.markUnauthorized();
        },
        wsOptions: options.wsOptions,
    });

    const cache =
        options.cache ??
        new AppCache({
            getPinnedSessions: () =>
                workspaceRef === null ? [] : collectPinnedSessions(workspaceRef.store.getState().pinsByHost),
            nowMs: options.nowMs,
        });

    const connection = createConnectionStore({
        client,
        nowMs: options.nowMs,
        storage: options.connectionStorage,
        storageKey: options.connectionStorageKey,
    });
    const workspace = createWorkspaceStore({
        cache: cache.catalog,
        storage: options.workspaceStorage,
        storageKey: options.workspaceStorageKey,
    });
    const sessionPool = createSessionPool({
        cache: cache.sessions,
        client,
    });

    connectionRef = connection;
    workspaceRef = workspace;

    const unsubscribeSocketStatus = client.subscribeSocketStatus((socketStatus) => {
        connection.actions.syncSocketStatus(socketStatus);
    });
    connection.actions.syncSocketStatus(client.getSocketStatus());

    let authProbeInFlight = false;
    const unsubscribeHandshakeFailure = client.subscribeSocketHandshakeFailure(() => {
        const { status } = connection.store.getState();
        if (status.phase !== "connected" || authProbeInFlight) {
            return;
        }
        const { auth, host } = status;
        const probedToken = auth.kind === "token" ? auth.token : undefined;
        authProbeInFlight = true;
        void client
            .authStatus({
                baseUrl: host.httpBaseUrl,
                ...(probedToken === undefined ? {} : { token: probedToken }),
            })
            .then((probe) => {
                const current = connection.store.getState().status;
                if (
                    !probe.authenticated &&
                    current.phase === "connected" &&
                    current.host.httpBaseUrl === host.httpBaseUrl &&
                    current.auth.kind === auth.kind &&
                    (current.auth.kind === "token" ? current.auth.token : undefined) === probedToken
                ) {
                    connection.actions.markUnauthorized();
                }
            })
            .catch(() => {
                // Network errors leave the WebSocket reconnect loop running until the server returns.
            })
            .finally(() => {
                authProbeInFlight = false;
            });
    });

    let activeHostCleanup: (() => void) | null = null;

    const deactivateHost = (clearCache: boolean): void => {
        activeHostCleanup?.();
        activeHostCleanup = null;
        if (clearCache) {
            void cache.clearAll().catch(() => {});
        }
    };

    const activateHost = (hostId: HostId): void => {
        const unsubscribeCatalog = client.subscribeCatalog((message) => {
            workspace.actions.applyStreamMessage(message);
        });
        const unsubscribeSession = client.subscribeSession((message) => {
            sessionPool.handleStreamMessage(message);
        });
        void workspace.actions.activateHost(hostId);
        sessionPool.setActiveHost(hostId);

        activeHostCleanup = () => {
            unsubscribeSession();
            unsubscribeCatalog();
            workspace.actions.resetConnectionState();
            sessionPool.dispose();
        };
    };

    const unsubscribeStatusToasts = connection.store.subscribe(
        (state) => state.status,
        (nextStatus, prevStatus) => {
            syncConnectionToasts(prevStatus, nextStatus, connection.actions.reconnectSocket);
        },
    );

    const unsubscribeHostBoundary = connection.store.subscribe(
        (state) => (state.status.phase === "connected" ? state.status.hostId : null),
        (nextHostId, prevHostId) => {
            if (nextHostId === prevHostId) {
                return;
            }
            if (prevHostId !== null) {
                deactivateHost(nextHostId === null);
            }
            if (nextHostId !== null) {
                activateHost(nextHostId);
            }
        },
    );

    const initialStatus = connection.store.getState().status;
    if (initialStatus.phase === "connected") {
        activateHost(initialStatus.hostId);
    }

    if (options.autoRestore ?? true) {
        void connection.actions.restoreLastHost();
    }

    let disposed = false;

    return {
        cache,
        client,
        connection,

        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            deactivateHost(false);
            unsubscribeHostBoundary();
            unsubscribeStatusToasts();
            unsubscribeHandshakeFailure();
            unsubscribeSocketStatus();
            client.disconnectSocket();
        },

        sessionPool,
        workspace,
    };
}

/** Return the lazily-initialized browser singleton {@link AppRuntime}. */
export function getAppRuntime(): AppRuntime {
    defaultRuntime ??= createAppRuntime();
    return defaultRuntime;
}

function collectPinnedSessions(pinsByHost: PinsByHost): readonly PinnedSessionKey[] {
    const pinned: PinnedSessionKey[] = [];
    for (const [hostId, sessionIds] of Object.entries(pinsByHost)) {
        for (const sessionId of sessionIds) {
            pinned.push({ hostId, sessionId });
        }
    }
    return pinned;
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
