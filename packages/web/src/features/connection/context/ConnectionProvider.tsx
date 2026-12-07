import type { StateStorage } from "zustand/middleware";

import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import type { NormalizedHost, PiviaClient } from "@/core/api";

import type { ConnectionActions, ConnectionClient, ConnectionState } from "../store/types";

import { type ConnectionStore, createConnectionStore } from "../store";

/** Narrow auth/host port bound to `PiviaClient` while {@link ConnectionProvider} is mounted. */
export interface ConnectionAuthBinding {
    readonly getHost: () => NormalizedHost | undefined;
    readonly getToken: () => string | undefined;
    readonly onUnauthorized: () => void;
}

/** Narrow transport surface required by a managed {@link ConnectionProvider}. */
export type ConnectionProviderClient = ConnectionClient &
    Pick<PiviaClient, "getSocketStatus" | "subscribeSocketHandshakeFailure" | "subscribeSocketStatus">;

/** Props for {@link ConnectionProvider} using an externally supplied {@link ConnectionStore} (tests/stories). */
export interface ConnectionProviderInjectedProps {
    readonly children: ReactNode;
    readonly store: ConnectionStore;
}

/** Props for {@link ConnectionProvider} owning the {@link ConnectionStore} lifecycle. */
export interface ConnectionProviderManagedProps {
    readonly autoRestore?: boolean | undefined;
    readonly bindClient?: ((binding: ConnectionAuthBinding) => () => void) | undefined;
    readonly children: ReactNode;
    readonly client: ConnectionProviderClient;
    readonly nowMs?: (() => number) | undefined;
    readonly onSessionCleared?: (() => void) | undefined;
    readonly storage?: StateStorage | undefined;
    readonly storageKey?: string | undefined;
    readonly store?: undefined;
}

/** Props for {@link ConnectionProvider}. */
export type ConnectionProviderProps = ConnectionProviderInjectedProps | ConnectionProviderManagedProps;

const ConnectionContext = createContext<ConnectionStore | null>(null);

/**
 * Provide a {@link ConnectionStore} to the connection feature subtree.
 *
 * Pass `store` directly in tests and Storybook stories to skip transport subscriptions, or pass
 * `client` to let the provider own store creation, socket status sync, and handshake auth probes.
 */
export function ConnectionProvider(props: ConnectionProviderProps): ReactElement {
    const [resolved] = useState<ConnectionStore>(() =>
        props.store !== undefined
            ? props.store
            : createConnectionStore({
                  client: props.client,
                  nowMs: props.nowMs,
                  storage: props.storage,
                  storageKey: props.storageKey,
              }),
    );

    const managed = props.store === undefined ? props : null;
    const autoRestore = managed?.autoRestore ?? true;
    const bindClient = managed?.bindClient;
    const client = managed?.client;
    const onSessionCleared = managed?.onSessionCleared;

    const onSessionClearedRef = useRef(onSessionCleared);
    useEffect(() => {
        onSessionClearedRef.current = onSessionCleared;
    }, [onSessionCleared]);

    useEffect(() => {
        if (client === undefined) {
            return;
        }

        const unbindClient = bindClient?.({
            getHost: () => {
                const { status } = resolved.store.getState();
                return status.phase === "idle" ? undefined : status.host;
            },
            getToken: () => {
                const { status } = resolved.store.getState();
                return status.phase === "connected" && status.auth.kind === "token" ? status.auth.token : undefined;
            },
            onUnauthorized: () => {
                resolved.actions.markUnauthorized();
            },
        });

        const unsubscribeSocketStatus = client.subscribeSocketStatus((socketStatus) => {
            resolved.actions.syncSocketStatus(socketStatus);
        });
        resolved.actions.syncSocketStatus(client.getSocketStatus());

        let authProbeInFlight = false;
        const unsubscribeHandshakeFailure = client.subscribeSocketHandshakeFailure(() => {
            const { status } = resolved.store.getState();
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
                    const current = resolved.store.getState().status;
                    if (
                        !probe.authenticated &&
                        current.phase === "connected" &&
                        current.host.httpBaseUrl === host.httpBaseUrl &&
                        current.auth.kind === auth.kind &&
                        (current.auth.kind === "token" ? current.auth.token : undefined) === probedToken
                    ) {
                        resolved.actions.markUnauthorized();
                    }
                })
                .catch(() => {
                    // Network errors leave the WebSocket reconnect loop running until the server returns.
                })
                .finally(() => {
                    authProbeInFlight = false;
                });
        });

        const unsubscribeHostBoundary = resolved.store.subscribe(
            (state) => (state.status.phase === "connected" ? state.status.hostId : null),
            (nextHostId, prevHostId) => {
                if (prevHostId !== null && nextHostId === null) {
                    onSessionClearedRef.current?.();
                }
            },
        );

        if (autoRestore) {
            void resolved.actions.restoreLastHost();
        }

        return () => {
            unsubscribeHostBoundary();
            unsubscribeHandshakeFailure();
            unsubscribeSocketStatus();
            unbindClient?.();
        };
    }, [autoRestore, bindClient, client, resolved]);

    return <ConnectionContext value={resolved}>{props.children}</ConnectionContext>;
}

/** Access stable {@link ConnectionActions} inside {@link ConnectionProvider} without state subscription. */
export function useConnectionActions(): ConnectionActions {
    return useConnectionContext().actions;
}

/** Subscribe to a derived slice of {@link ConnectionState} inside {@link ConnectionProvider}. */
export function useConnectionStore<T>(selector: (state: ConnectionState) => T): T {
    return useStore(useConnectionContext().store, selector);
}

/**
 * Access the underlying vanilla {@link ConnectionStore} `store` handle for imperative reads or
 * subscriptions (for example, wrapping phase transitions in `startViewTransition`).
 */
export function useConnectionStoreApi(): ConnectionStore["store"] {
    return useConnectionContext().store;
}

function useConnectionContext(): ConnectionStore {
    const context = useContext(ConnectionContext);
    if (context === null) {
        throw new Error("Connection hooks must be used inside <ConnectionProvider>.");
    }
    return context;
}
