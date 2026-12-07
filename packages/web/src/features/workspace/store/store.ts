import { createJSONStorage, persist, subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";

import { Logger } from "@/core/logger";
import { createSafeStateStorage } from "@/core/storage";
import { createLatestWins } from "@/shared/utils/latest-wins";

import type { WorkspaceActions, WorkspaceState, WorkspaceStoreOptions } from "./types";

import { parsePersistedWorkspace } from "./persist";
import { reduceCatalogMessage, toggleCollapsedFolder, togglePinForHost } from "./reducer";

/** Default `localStorage` key used for per-host pinned session IDs. */
export const DEFAULT_WORKSPACE_STORAGE_KEY = "pivia.workspace.v1";

const initialWorkspaceState: WorkspaceState = {
    collapsedFolders: [],
    hostId: null,
    pinsByHost: {},
    query: "",
    sessions: [],
    sync: { kind: "idle" },
};

/** Workspace state store and imperative actions returned by {@link createWorkspaceStore}. */
export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;

/**
 * Create the workspace catalog, filter, and per-host pin store.
 *
 * Session summaries are cached in IndexedDB via `options.cache` (never `localStorage`); only
 * lightweight `pinsByHost` preferences persist through Zustand `persist`.
 */
export function createWorkspaceStore(options: WorkspaceStoreOptions = {}) {
    const storage = options.storage ?? createSafeStateStorage();
    const storageKey = options.storageKey ?? DEFAULT_WORKSPACE_STORAGE_KEY;
    const latestOp = createLatestWins();

    const store = createStore<WorkspaceState>()(
        persist(
            subscribeWithSelector(() => initialWorkspaceState),
            {
                merge(persistedState, currentState) {
                    const validated = parsePersistedWorkspace(persistedState);
                    return {
                        ...currentState,
                        pinsByHost: validated.pinsByHost,
                    };
                },
                name: storageKey,
                partialize(state) {
                    return {
                        pinsByHost: state.pinsByHost,
                    };
                },
                storage: createJSONStorage(() => storage),
                version: 1,
            },
        ),
    );

    const set = store.setState;
    const get = store.getState;

    const actions: WorkspaceActions = {
        async activateHost(hostId) {
            const { opId } = latestOp.begin();
            set({
                hostId,
                sessions: [],
                sync: { kind: "idle" },
            });

            if (options.cache === undefined) {
                latestOp.finish(opId);
                return;
            }

            let cached;
            try {
                cached = await options.cache.read(hostId);
            } catch (error) {
                Logger.warn("Failed to hydrate workspace catalog cache", error);
                return;
            } finally {
                latestOp.finish(opId);
            }

            // Ignore stale hydration if the user switched hosts or a live snapshot arrived first.
            if (!latestOp.isCurrent(opId) || cached.kind !== "hit" || get().sync.kind === "live") {
                return;
            }

            set({
                sessions: cached.value.sessions,
                sync: { kind: "cached", updatedAtMs: cached.value.updatedAtMs },
            });
        },

        applyStreamMessage(message) {
            const { hostId } = get();
            set((state) => reduceCatalogMessage(state, message));

            if (hostId === null || options.cache === undefined) {
                return;
            }

            let writePromise: Promise<unknown>;
            switch (message.type) {
                case "catalog:remove":
                    writePromise = options.cache.removeSession(hostId, message.id);
                    break;
                case "catalog:snapshot":
                    writePromise = options.cache.replaceSnapshot(hostId, message.snapshot);
                    break;
                case "catalog:upsert":
                    writePromise = options.cache.upsertSession(hostId, message.session);
                    break;
            }
            void writePromise.catch((error: unknown) => {
                Logger.warn("Failed to persist workspace catalog update", error);
            });
        },

        resetConnectionState() {
            latestOp.cancel();
            set((state) => {
                if (
                    state.hostId === null &&
                    state.query === "" &&
                    state.sessions.length === 0 &&
                    state.sync.kind === "idle"
                ) {
                    return state;
                }
                return {
                    hostId: null,
                    query: "",
                    sessions: [],
                    sync: { kind: "idle" },
                };
            });
        },

        setQuery(query) {
            set((state) => (state.query === query ? state : { query }));
        },

        toggleFolder(cwd) {
            set((state) => ({
                collapsedFolders: toggleCollapsedFolder(state.collapsedFolders, cwd),
            }));
        },

        togglePin(hostId, sessionId) {
            set((state) => ({
                pinsByHost: togglePinForHost(state.pinsByHost, hostId, sessionId),
            }));
        },
    };

    return { actions, store };
}
