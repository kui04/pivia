import type { HostId } from "@pivia/protocol";

import { createJSONStorage, persist, subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";

import { ApiError, isAbortError, type NormalizedHost, parseHostAddress } from "@/core/api";
import { createSafeStateStorage } from "@/core/storage";
import { createLatestWins } from "@/shared/utils/latest-wins";

import type {
    ConnectionActions,
    ConnectionAuth,
    ConnectionFailure,
    ConnectionFailureField,
    ConnectionState,
    ConnectionStoreOptions,
} from "./types";

import { clearHostToken, findSavedToken, parsePersistedConnection, removeHostEntry, upsertRecentHost } from "./persist";

/** Default `localStorage` key used for persisted host history and tokens. */
export const DEFAULT_CONNECTION_STORAGE_KEY = "pivia.connection.v1";

const initialConnectionState: ConnectionState = {
    lastHostUrl: null,
    recentHosts: [],
    status: { phase: "idle" },
};

/** Connection state store and imperative actions returned by {@link createConnectionStore}. */
export type ConnectionStore = ReturnType<typeof createConnectionStore>;

/**
 * Create the host connection and authentication store.
 *
 * Keeps `AbortController` and async generation counters outside reactive state so concurrent host
 * switches or sign-outs never apply stale probe responses.
 */
export function createConnectionStore(options: ConnectionStoreOptions) {
    const nowMs = options.nowMs ?? (() => Date.now());
    const storage = options.storage ?? createSafeStateStorage();
    const storageKey = options.storageKey ?? DEFAULT_CONNECTION_STORAGE_KEY;
    const latestOp = createLatestWins();

    const store = createStore<ConnectionState>()(
        persist(
            subscribeWithSelector(() => initialConnectionState),
            {
                merge(persistedState, currentState) {
                    const validated = parsePersistedConnection(persistedState);
                    return {
                        ...currentState,
                        lastHostUrl: validated.lastHostUrl,
                        recentHosts: validated.recentHosts,
                    };
                },
                name: storageKey,
                partialize(state) {
                    return {
                        lastHostUrl: state.lastHostUrl,
                        recentHosts: state.recentHosts,
                    };
                },
                storage: createJSONStorage(() => storage),
                version: 1,
            },
        ),
    );

    const set = store.setState;
    const get = store.getState;

    const applyConnected = (
        host: NormalizedHost,
        hostId: HostId,
        serverVersion: string,
        auth: ConnectionAuth,
    ): void => {
        const connectedAtMs = nowMs();
        set((state) => ({
            lastHostUrl: host.httpBaseUrl,
            recentHosts: upsertRecentHost(state.recentHosts, {
                httpBaseUrl: host.httpBaseUrl,
                lastConnectedAtMs: connectedAtMs,
                ...(auth.kind === "token" ? { token: auth.token } : {}),
            }),
            status: {
                auth,
                host,
                hostId,
                phase: "connected",
                serverVersion,
                socketStatus: "closed",
            },
        }));
        options.client.connectSocket();
    };

    const actions: ConnectionActions = {
        clearError() {
            set((state) => {
                const { status } = state;
                if (status.phase === "idle" && status.failure !== undefined) {
                    return {
                        status:
                            status.prefillHost === undefined
                                ? { phase: "idle" }
                                : { phase: "idle", prefillHost: status.prefillHost },
                    };
                }
                return state;
            });
        },

        async connectToHost(rawAddress, password) {
            const parsed = parseHostAddress(rawAddress);
            if (!parsed.ok) {
                set({
                    status: {
                        failure: { field: "host", message: parsed.reason },
                        phase: "idle",
                        prefillHost: rawAddress,
                    },
                });
                return;
            }

            const { opId, signal } = latestOp.begin();
            const prev = get();
            const wasConnected = prev.status.phase === "connected";

            if (wasConnected) {
                options.client.disconnectSocket();
            }

            const savedToken = findSavedToken(prev.recentHosts, parsed.host.httpBaseUrl);
            set({ status: { host: parsed.host, phase: "connecting" } });

            const hasPassword = password !== undefined && password.length > 0;

            try {
                if (hasPassword) {
                    const [health, loginResult] = await Promise.all([
                        options.client.health({ baseUrl: parsed.host.httpBaseUrl, signal }),
                        options.client.login(password, {
                            baseUrl: parsed.host.httpBaseUrl,
                            signal,
                        }),
                    ]);

                    if (!latestOp.isCurrent(opId)) {
                        return;
                    }

                    applyConnected(parsed.host, health.hostId, health.version, {
                        kind: "token",
                        token: loginResult.token,
                    });
                    return;
                }

                const [health, authStatus] = await Promise.all([
                    options.client.health({ baseUrl: parsed.host.httpBaseUrl, signal }),
                    options.client.authStatus({
                        baseUrl: parsed.host.httpBaseUrl,
                        signal,
                        ...(savedToken === undefined ? {} : { token: savedToken }),
                    }),
                ]);

                if (!latestOp.isCurrent(opId)) {
                    return;
                }

                if (authStatus.authenticated) {
                    const auth: ConnectionAuth =
                        authStatus.authRequired && savedToken !== undefined
                            ? { kind: "token", token: savedToken }
                            : { kind: "none" };
                    applyConnected(parsed.host, health.hostId, health.version, auth);
                    return;
                }

                set(
                    idleAfterTokenClear(parsed.host.httpBaseUrl, {
                        field: "password",
                        message:
                            savedToken === undefined
                                ? "This server requires a password."
                                : "Session expired. Enter password to sign in.",
                    }),
                );
            } catch (error) {
                if (!latestOp.isCurrent(opId) || isAbortError(error)) {
                    return;
                }
                const failureField: ConnectionFailureField =
                    hasPassword && error instanceof ApiError && (error.isUnauthorized || error.isRateLimited)
                        ? "password"
                        : "host";
                set({
                    status: {
                        failure: toConnectionFailure(error, failureField),
                        phase: "idle",
                        prefillHost: parsed.host.httpBaseUrl,
                    },
                });
            } finally {
                latestOp.finish(opId);
            }
        },

        disconnect() {
            latestOp.cancel();
            const current = get().status;
            const wasConnected = current.phase === "connected";
            if (wasConnected) {
                options.client.disconnectSocket();
            }
            set((state) =>
                state.lastHostUrl === null &&
                state.status.phase === "idle" &&
                state.status.failure === undefined &&
                state.status.prefillHost === undefined
                    ? state
                    : { lastHostUrl: null, status: { phase: "idle" } },
            );
        },

        markUnauthorized() {
            latestOp.cancel();
            const current = get().status;
            if (current.phase !== "connected") {
                return;
            }
            options.client.disconnectSocket();
            const { host } = current;
            set(
                idleAfterTokenClear(host.httpBaseUrl, {
                    field: "password",
                    message: "Session expired. Please sign in again.",
                }),
            );
        },

        reconnectSocket() {
            if (get().status.phase !== "connected") {
                return;
            }
            options.client.connectSocket();
        },

        removeRecentHost(httpBaseUrl) {
            set((state) => {
                const recentHosts = removeHostEntry(state.recentHosts, httpBaseUrl);
                const lastHostUrl = state.lastHostUrl === httpBaseUrl ? null : state.lastHostUrl;
                if (recentHosts === state.recentHosts && lastHostUrl === state.lastHostUrl) {
                    return state;
                }
                return { lastHostUrl, recentHosts };
            });
        },

        async restoreLastHost() {
            const { lastHostUrl, status } = get();
            if (status.phase !== "idle" || lastHostUrl === null) {
                return;
            }
            await actions.connectToHost(lastHostUrl);
        },

        async signOut() {
            latestOp.cancel();
            const current = get().status;
            if (current.phase !== "connected") {
                return;
            }
            options.client.disconnectSocket();
            const { auth, host } = current;

            if (auth.kind === "none") {
                set({ lastHostUrl: null, status: { phase: "idle" } });
                return;
            }

            // Clear local token and transition synchronously so slow/offline servers or
            // concurrent host switches never leave a revoked token active or persisted.
            set(idleAfterTokenClear(host.httpBaseUrl));

            try {
                await options.client.logout({
                    baseUrl: host.httpBaseUrl,
                    token: auth.token,
                });
            } catch {
                // Best-effort server token revocation; local sign-out already completed.
            }
        },

        syncSocketStatus(socketStatus) {
            set((state) => {
                if (state.status.phase !== "connected" || state.status.socketStatus === socketStatus) {
                    return state;
                }
                return {
                    status: {
                        ...state.status,
                        socketStatus,
                    },
                };
            });
        },
    };

    return { actions, store };
}

/**
 * Return to `idle` on `httpBaseUrl` with its stored token cleared.
 *
 * A rejected token passes a `failure` so the gate asks for a password; sign-out passes none and
 * leaves the form untouched.
 */
function idleAfterTokenClear(
    httpBaseUrl: string,
    failure?: ConnectionFailure,
): (state: ConnectionState) => Pick<ConnectionState, "recentHosts" | "status"> {
    return (state) => ({
        recentHosts: clearHostToken(state.recentHosts, httpBaseUrl),
        status: {
            ...(failure === undefined ? {} : { failure }),
            phase: "idle",
            prefillHost: httpBaseUrl,
        },
    });
}

function toConnectionFailure(error: unknown, field: ConnectionFailureField): ConnectionFailure {
    if (error instanceof ApiError) {
        return {
            field,
            message: error.message,
            ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }),
        };
    }
    if (error instanceof Error && error.message.length > 0) {
        return { field, message: error.message };
    }
    return { field, message: "Unable to connect to server." };
}
