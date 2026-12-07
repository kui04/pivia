import type { HostId } from "@pivia/protocol";
import type { StateStorage } from "zustand/middleware";

import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useState } from "react";
import { useStore } from "zustand";

import type { PiviaClient } from "@/core/api";
import type { CatalogCache, PinnedSessionKey } from "@/core/cache";

import type { PinsByHost, WorkspaceActions, WorkspaceState } from "../store/types";

import { createWorkspaceStore, type WorkspaceStore } from "../store";

/** Callback registering the active pinned-sessions reader with the cache layer. */
export type PinnedSessionsBinder = (provider: () => readonly PinnedSessionKey[]) => () => void;

/** Narrow transport surface required by a managed {@link WorkspaceProvider}. */
export type WorkspaceProviderClient = Pick<PiviaClient, "subscribeCatalog">;

/** Props for {@link WorkspaceProvider} using an externally supplied {@link WorkspaceStore} (tests/stories). */
export interface WorkspaceProviderInjectedProps {
    readonly children: ReactNode;
    readonly store: WorkspaceStore;
}

/** Props for {@link WorkspaceProvider} owning a host-scoped {@link WorkspaceStore}. */
export interface WorkspaceProviderManagedProps {
    readonly bindPinnedSessions?: PinnedSessionsBinder | undefined;
    readonly cache?: CatalogCache | undefined;
    readonly children: ReactNode;
    readonly client: WorkspaceProviderClient;
    readonly hostId: HostId;
    readonly storage?: StateStorage | undefined;
    readonly storageKey?: string | undefined;
    readonly store?: undefined;
}

/** Props for {@link WorkspaceProvider}. */
export type WorkspaceProviderProps = WorkspaceProviderInjectedProps | WorkspaceProviderManagedProps;

const WorkspaceContext = createContext<null | WorkspaceStore>(null);

/** Access stable {@link WorkspaceActions} inside {@link WorkspaceProvider} without state subscription. */
export function useWorkspaceActions(): WorkspaceActions {
    return useWorkspaceContext().actions;
}

/** Subscribe to a derived slice of {@link WorkspaceState} inside {@link WorkspaceProvider}. */
export function useWorkspaceStore<T>(selector: (state: WorkspaceState) => T): T {
    return useStore(useWorkspaceContext().store, selector);
}

/**
 * Provide a host-scoped {@link WorkspaceStore} to the workspace subtree.
 *
 * Mount inside the connected phase (keyed by `hostId`) so host switches and disconnects reset the
 * workspace store lifecycle cleanly.
 */
export function WorkspaceProvider(props: WorkspaceProviderProps): ReactElement {
    const [resolved] = useState<WorkspaceStore>(() =>
        props.store !== undefined
            ? props.store
            : createWorkspaceStore({
                  cache: props.cache,
                  storage: props.storage,
                  storageKey: props.storageKey,
              }),
    );

    const managed = props.store === undefined ? props : null;
    const bindPinnedSessions = managed?.bindPinnedSessions;
    const client = managed?.client;
    const hostId = managed?.hostId;

    useEffect(() => {
        if (client === undefined || hostId === undefined) {
            return;
        }

        const unbindPins = bindPinnedSessions?.(() => collectPinnedSessions(resolved.store.getState().pinsByHost));
        const unsubscribeCatalog = client.subscribeCatalog((message) => {
            resolved.actions.applyStreamMessage(message);
        });
        void resolved.actions.activateHost(hostId);

        return () => {
            unsubscribeCatalog();
            unbindPins?.();
            resolved.actions.resetConnectionState();
        };
    }, [bindPinnedSessions, client, hostId, resolved]);

    return <WorkspaceContext value={resolved}>{props.children}</WorkspaceContext>;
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

function useWorkspaceContext(): WorkspaceStore {
    const context = useContext(WorkspaceContext);
    if (context === null) {
        throw new Error("Workspace hooks must be used inside <WorkspaceProvider>.");
    }
    return context;
}
