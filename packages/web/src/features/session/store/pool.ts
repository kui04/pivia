import type { HostId, SessionId, SessionSnapshot, SessionStreamMessage } from "@pivia/protocol";

import { subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";
import { shallow } from "zustand/vanilla/shallow";

import type { SessionPoolIndexState, SessionPoolOptions } from "./types";

import { isSessionBusy } from "./reducer";
import { createSessionStore, type SessionStore } from "./store";

/** Flyweight registry managing per-session vanilla stores. */
export interface SessionPool {
    /** Ensure `sessionId` has an attached store for the active host. */
    readonly attach: (sessionId: SessionId) => SessionStore;
    /** Register and hydrate a store from `session:create` without sending a duplicate `session:attach`. */
    readonly attachCreated: (snapshot: SessionSnapshot) => SessionStore;
    /** Detach and remove every pooled session store (for example on sign-out, 401, or host switch). */
    readonly clearAll: () => void;
    /** Detach and remove one session store from the pool. */
    readonly detach: (sessionId: SessionId) => void;
    /** Release all internal subscriptions and tear down pooled stores. */
    readonly dispose: () => void;
    /** Return the existing store for `sessionId` if pooled, without attaching it. */
    readonly getStore: (sessionId: SessionId) => null | SessionStore;
    /** Route one multiplexed `session:*` push message to the matching pooled store. */
    readonly handleStreamMessage: (message: SessionStreamMessage) => void;
    /** Lightweight reactive store tracking attached, visible, busy, and pending-UI session IDs. */
    readonly index: SessionPoolIndexStore;
    /**
     * Increment the pane visibility ref-count for `sessionId` and attach its store if needed.
     *
     * Returns an idempotent release callback that decrements the count without detaching the store.
     */
    readonly retainVisibility: (sessionId: SessionId) => () => void;
    /** Bind the pool to the currently connected server `HostId` (or `null` when disconnected). */
    readonly setActiveHost: (hostId: HostId | null) => void;
    /** Declare the exact set of sessions currently displayed in workspace panes. */
    readonly setVisibleSessions: (sessionIds: ReadonlySet<SessionId>) => void;
    /** Subscribe to `session:replaced` transitions across pooled sessions. */
    readonly subscribeReplaced: (listener: (prevSessionId: SessionId, nextSessionId: SessionId) => void) => () => void;
}

/** Reactive index store exposing lightweight cross-session status for the sidebar and chrome. */
export type SessionPoolIndexStore = ReturnType<typeof createSessionPoolIndexStore>;

interface PoolEntry {
    hasPendingUi: boolean;
    readonly store: SessionStore;
    unsubscribe: () => void;
    wasBusy: boolean;
}

const initialPoolIndexState: SessionPoolIndexState = {
    attachedIds: [],
    busyIds: [],
    pendingUiIds: [],
    visibleIds: [],
};

/** Create the multi-session store pool. */
export function createSessionPool(options: SessionPoolOptions): SessionPool {
    const index = createSessionPoolIndexStore();
    const entries = new Map<SessionId, PoolEntry>();
    let explicitVisibleIds = new Set<SessionId>();
    const visibilityCounts = new Map<SessionId, number>();
    const replacedListeners = new Set<(prevSessionId: SessionId, nextSessionId: SessionId) => void>();
    let activeHostId: HostId | null = null;

    const computeVisibleIds = (): Set<SessionId> => {
        const combined = new Set(explicitVisibleIds);
        for (const [id, count] of visibilityCounts) {
            if (count > 0) {
                combined.add(id);
            }
        }
        return combined;
    };

    const publishIndex = (): void => {
        const attachedIds: SessionId[] = [];
        const busyIds: SessionId[] = [];
        const pendingUiIds: SessionId[] = [];
        for (const [id, entry] of entries) {
            attachedIds.push(id);
            if (entry.wasBusy) {
                busyIds.push(id);
            }
            if (entry.hasPendingUi) {
                pendingUiIds.push(id);
            }
        }
        const visibleList = [...computeVisibleIds()];

        index.setState((prev) => {
            if (
                shallow(prev.attachedIds, attachedIds) &&
                shallow(prev.busyIds, busyIds) &&
                shallow(prev.pendingUiIds, pendingUiIds) &&
                shallow(prev.visibleIds, visibleList)
            ) {
                return prev;
            }
            return {
                attachedIds,
                busyIds,
                pendingUiIds,
                visibleIds: visibleList,
            };
        });
    };

    const handleReplaced = (prevSessionId: SessionId, nextSessionId: SessionId): void => {
        const entry = entries.get(prevSessionId);
        if (entry !== undefined && prevSessionId !== nextSessionId) {
            entries.delete(prevSessionId);
            const existingTarget = entries.get(nextSessionId);
            if (existingTarget !== undefined) {
                existingTarget.unsubscribe();
                void existingTarget.store.actions.detach();
            }
            entries.set(nextSessionId, entry);
        }
        if (explicitVisibleIds.has(prevSessionId)) {
            explicitVisibleIds.delete(prevSessionId);
            explicitVisibleIds.add(nextSessionId);
        }
        const retainedCount = visibilityCounts.get(prevSessionId);
        if (retainedCount !== undefined) {
            visibilityCounts.delete(prevSessionId);
            if (prevSessionId !== nextSessionId) {
                visibilityCounts.set(nextSessionId, (visibilityCounts.get(nextSessionId) ?? 0) + retainedCount);
            }
        }
        options.onSessionReplaced?.(prevSessionId, nextSessionId);
        for (const listener of replacedListeners) {
            listener(prevSessionId, nextSessionId);
        }
        publishIndex();
    };

    const ensureEntry = (sessionId: SessionId): { readonly created: boolean; readonly entry: PoolEntry } => {
        const existing = entries.get(sessionId);
        if (existing !== undefined) {
            return { created: false, entry: existing };
        }

        const store = createSessionStore({
            cache: options.cache,
            client: options.client,
            onReplaced: handleReplaced,
            sessionId,
        });

        const initial = store.store.getState();
        const entry: PoolEntry = {
            hasPendingUi: (initial.runtime?.pendingUiRequests.length ?? 0) > 0,
            store,
            unsubscribe: () => {},
            wasBusy: isSessionBusy(initial),
        };

        entry.unsubscribe = store.store.subscribe((nextState) => {
            const busy = isSessionBusy(nextState);
            const pendingUi = (nextState.runtime?.pendingUiRequests.length ?? 0) > 0;
            if (busy === entry.wasBusy && pendingUi === entry.hasPendingUi) {
                return;
            }
            entry.wasBusy = busy;
            entry.hasPendingUi = pendingUi;
            publishIndex();
        });

        entries.set(sessionId, entry);
        return { created: true, entry };
    };

    const attachInternal = (sessionId: SessionId): SessionStore => {
        const { created, entry } = ensureEntry(sessionId);
        if (!created) {
            return entry.store;
        }

        if (activeHostId !== null) {
            void entry.store.actions.attach(activeHostId);
        }

        publishIndex();
        return entry.store;
    };

    const clearAll = (): void => {
        for (const entry of entries.values()) {
            entry.unsubscribe();
            void entry.store.actions.detach();
        }
        entries.clear();
        publishIndex();
    };

    return {
        attach(sessionId) {
            return attachInternal(sessionId);
        },

        attachCreated(snapshot) {
            const { entry } = ensureEntry(snapshot.sessionId);
            if (activeHostId !== null) {
                entry.store.actions.attachSnapshot(activeHostId, snapshot);
            } else {
                entry.store.actions.handleStreamMessage({
                    sessionId: snapshot.sessionId,
                    snapshot,
                    type: "session:snapshot",
                });
            }
            publishIndex();
            return entry.store;
        },

        clearAll,

        detach(sessionId) {
            const entry = entries.get(sessionId);
            if (entry === undefined) {
                return;
            }
            entries.delete(sessionId);
            explicitVisibleIds.delete(sessionId);
            visibilityCounts.delete(sessionId);
            entry.unsubscribe();
            void entry.store.actions.detach();
            publishIndex();
        },

        dispose() {
            explicitVisibleIds = new Set();
            visibilityCounts.clear();
            activeHostId = null;
            clearAll();
        },

        getStore(sessionId) {
            return entries.get(sessionId)?.store ?? null;
        },

        handleStreamMessage(message) {
            const entry = entries.get(message.sessionId);
            entry?.store.actions.handleStreamMessage(message);
        },

        index,

        retainVisibility(sessionId) {
            const prevCount = visibilityCounts.get(sessionId) ?? 0;
            visibilityCounts.set(sessionId, prevCount + 1);
            if (prevCount === 0) {
                attachInternal(sessionId);
                publishIndex();
            }

            let released = false;
            return () => {
                if (released) {
                    return;
                }
                released = true;
                const current = visibilityCounts.get(sessionId);
                if (current === undefined) {
                    return;
                }
                if (current <= 1) {
                    visibilityCounts.delete(sessionId);
                    publishIndex();
                } else {
                    visibilityCounts.set(sessionId, current - 1);
                }
            };
        },

        setActiveHost(hostId) {
            if (hostId === activeHostId) {
                return;
            }
            if (activeHostId !== null) {
                clearAll();
            }
            activeHostId = hostId;
            if (hostId !== null) {
                for (const id of computeVisibleIds()) {
                    attachInternal(id);
                }
            }
        },

        setVisibleSessions(sessionIds) {
            if (shallow(explicitVisibleIds, sessionIds)) {
                return;
            }
            explicitVisibleIds = new Set(sessionIds);
            for (const id of explicitVisibleIds) {
                attachInternal(id);
            }
            publishIndex();
        },

        subscribeReplaced(listener) {
            replacedListeners.add(listener);
            return () => {
                replacedListeners.delete(listener);
            };
        },
    };
}

function createSessionPoolIndexStore() {
    return createStore<SessionPoolIndexState>()(subscribeWithSelector(() => initialPoolIndexState));
}
