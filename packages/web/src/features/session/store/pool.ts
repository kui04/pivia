import type { HostId, SessionId, SessionSnapshot, SessionStreamMessage } from "@pivia/protocol";

import { subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";
import { shallow } from "zustand/vanilla/shallow";

import type { SessionActions, SessionData, SessionPoolIndexState, SessionPoolOptions } from "./types";

import { createSessionStore, type SessionStore } from "./store";

/** Flyweight registry managing per-session vanilla stores. */
export interface SessionPool {
    /** Ensure `sessionId` has an attached store for the active host. */
    readonly attach: (sessionId: SessionId) => SessionStore;
    /** Register and hydrate a store from `session:create` without sending a duplicate `session:attach`. */
    readonly attachCreated: (snapshot: SessionSnapshot) => SessionStore;
    /**
     * Branch or clone `sessionId`. When `branchOptions` is supplied, attaches the branched session
     * and seeds its editor with any `selectedText` returned by the server.
     */
    readonly branchSession: (
        sessionId: SessionId,
        branchOptions?: { readonly entryId: string; readonly position: "at" | "before" },
    ) => Promise<SessionId>;
    /** Detach and remove every pooled session store (for example on sign-out, 401, or host switch). */
    readonly clearAll: () => void;
    /** Create a new session on the active host and hydrate its pooled store from the snapshot. */
    readonly createSession: (cwd: string) => Promise<SessionId>;
    /** Detach and remove one session store from the pool. */
    readonly detach: (sessionId: SessionId) => void;
    /** Release all internal subscriptions and tear down pooled stores. */
    readonly dispose: () => void;
    /** Return the existing store for `sessionId` if pooled, without attaching it. */
    readonly getStore: (sessionId: SessionId) => null | SessionStore;
    /** Route one multiplexed `session:*` push message to the matching pooled store. */
    readonly handleStreamMessage: (message: SessionStreamMessage) => void;
    /** Lightweight reactive store tracking attached and pending-UI session IDs. */
    readonly index: SessionPoolIndexStore;
    /** Detach and re-attach `sessionId`, resolving once attachment settles or rejecting on error. */
    readonly reattachSession: (sessionId: SessionId) => Promise<void>;
    /** Rename a pooled or unpooled session via `set_session_name` (transiently attaching if needed). */
    readonly renameSession: (sessionId: SessionId, name: string) => Promise<void>;
    /**
     * Increment the panel visibility ref-count for `sessionId` and attach its store if needed.
     *
     * Returns an idempotent release callback that decrements the count without detaching the store.
     */
    readonly retainVisibility: (sessionId: SessionId) => () => void;
    /** Bind the pool to the currently connected server `HostId` (or `null` when disconnected). */
    readonly setActiveHost: (hostId: HostId | null) => void;
    /** Subscribe to `session:replaced` transitions across pooled sessions. */
    readonly subscribeReplaced: (listener: (prevSessionId: SessionId, nextSessionId: SessionId) => void) => () => void;
}

interface PoolEntry {
    hasPendingUi: boolean;
    readonly store: SessionStore;
    unsubscribe: () => void;
}

/** Reactive index store exposing lightweight cross-session status for the sidebar and chrome. */
type SessionPoolIndexStore = ReturnType<typeof createSessionPoolIndexStore>;

const initialPoolIndexState: SessionPoolIndexState = {
    attachedIds: [],
    pendingUiIds: [],
};

/** Create the multi-session store pool. */
export function createSessionPool(options: SessionPoolOptions): SessionPool {
    const index = createSessionPoolIndexStore();
    const entries = new Map<SessionId, PoolEntry>();
    const visibilityCounts = new Map<SessionId, number>();
    const replacedListeners = new Set<(prevSessionId: SessionId, nextSessionId: SessionId) => void>();
    const attachmentWaiters = new Map<SessionStore, Set<() => void>>();
    let activeHostId: HostId | null = null;

    const cancelStoreWaiters = (store: SessionStore): void => {
        const waiters = attachmentWaiters.get(store);
        if (waiters === undefined) {
            return;
        }
        attachmentWaiters.delete(store);
        for (const cancel of waiters) {
            cancel();
        }
    };

    const waitForAttachment = (store: SessionStore): Promise<SessionData["attachment"]> => {
        const initial = store.store.getState().attachment;
        if (initial.kind !== "hydrating" && initial.kind !== "attaching") {
            return Promise.resolve(initial);
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            let unsubscribe = () => {};
            let waiters = attachmentWaiters.get(store);
            if (waiters === undefined) {
                waiters = new Set();
                attachmentWaiters.set(store, waiters);
            }

            const cleanup = (): void => {
                unsubscribe();
                waiters.delete(cancel);
                if (waiters.size === 0) {
                    attachmentWaiters.delete(store);
                }
            };

            const cancel = (): void => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                reject(new Error("Session detached before attachment completed."));
            };

            waiters.add(cancel);
            unsubscribe = store.store.subscribe(
                (state) => state.attachment,
                (attachment) => {
                    if (settled || attachment.kind === "hydrating" || attachment.kind === "attaching") {
                        return;
                    }
                    settled = true;
                    cleanup();
                    resolve(attachment);
                },
            );

            const current = store.store.getState().attachment;
            if (current.kind !== "hydrating" && current.kind !== "attaching") {
                settled = true;
                cleanup();
                resolve(current);
            }
        });
    };

    const publishIndex = (): void => {
        const attachedIds: SessionId[] = [];
        const pendingUiIds: SessionId[] = [];
        for (const [id, entry] of entries) {
            attachedIds.push(id);
            if (entry.hasPendingUi) {
                pendingUiIds.push(id);
            }
        }

        index.setState((prev) => {
            if (shallow(prev.attachedIds, attachedIds) && shallow(prev.pendingUiIds, pendingUiIds)) {
                return prev;
            }
            return {
                attachedIds,
                pendingUiIds,
            };
        });
    };

    const handleReplaced = (prevSessionId: SessionId, nextSessionId: SessionId): void => {
        const entry = entries.get(prevSessionId);
        if (entry !== undefined && prevSessionId !== nextSessionId) {
            entries.delete(prevSessionId);
            const existingTarget = entries.get(nextSessionId);
            if (existingTarget !== undefined) {
                cancelStoreWaiters(existingTarget.store);
                existingTarget.unsubscribe();
                void existingTarget.store.actions.detach();
            }
            entries.set(nextSessionId, entry);
        }
        const retainedCount = visibilityCounts.get(prevSessionId);
        if (retainedCount !== undefined) {
            visibilityCounts.delete(prevSessionId);
            if (prevSessionId !== nextSessionId) {
                visibilityCounts.set(nextSessionId, (visibilityCounts.get(nextSessionId) ?? 0) + retainedCount);
            }
        }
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
        };

        entry.unsubscribe = store.store.subscribe(
            (state) => (state.runtime?.pendingUiRequests.length ?? 0) > 0,
            (pendingUi) => {
                if (pendingUi === entry.hasPendingUi) {
                    return;
                }
                entry.hasPendingUi = pendingUi;
                publishIndex();
            },
        );

        entries.set(sessionId, entry);
        return { created: true, entry };
    };

    /**
     * Hydrate a freshly pooled store from a snapshot the create or branch call already returned.
     *
     * Without an active host there is no attach slot, so the snapshot is applied as a push message
     * instead of sending a redundant `session:attach`.
     */
    const hydrateFromSnapshot = (actions: SessionActions, snapshot: SessionSnapshot): void => {
        if (activeHostId !== null) {
            actions.attachSnapshot(activeHostId, snapshot);
            return;
        }
        actions.handleStreamMessage({ sessionId: snapshot.sessionId, snapshot, type: "session:snapshot" });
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
            cancelStoreWaiters(entry.store);
            entry.unsubscribe();
            void entry.store.actions.detach();
        }
        entries.clear();
        publishIndex();
    };

    const detachEntry = (sessionId: SessionId): void => {
        const entry = entries.get(sessionId);
        if (entry === undefined) {
            return;
        }
        cancelStoreWaiters(entry.store);
        entries.delete(sessionId);
        visibilityCounts.delete(sessionId);
        entry.unsubscribe();
        void entry.store.actions.detach();
        publishIndex();
    };

    return {
        attach(sessionId) {
            return attachInternal(sessionId);
        },

        attachCreated(snapshot) {
            const { entry } = ensureEntry(snapshot.sessionId);
            hydrateFromSnapshot(entry.store.actions, snapshot);
            publishIndex();
            return entry.store;
        },

        async branchSession(sessionId, branchOptions) {
            const response = await options.client.branchSession(sessionId, branchOptions);
            if (branchOptions !== undefined) {
                const nextStore = attachInternal(response.sessionId);
                if (response.selectedText !== null && response.selectedText.length > 0) {
                    nextStore.actions.setEditorText(response.selectedText);
                }
            }
            return response.sessionId;
        },

        clearAll,

        async createSession(cwd) {
            const response = await options.client.createSession(cwd);
            const { entry } = ensureEntry(response.snapshot.sessionId);
            hydrateFromSnapshot(entry.store.actions, response.snapshot);
            publishIndex();
            return response.snapshot.sessionId;
        },

        detach(sessionId) {
            detachEntry(sessionId);
        },

        dispose() {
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

        async reattachSession(sessionId) {
            detachEntry(sessionId);
            const nextStore = attachInternal(sessionId);
            const attachment = await waitForAttachment(nextStore);
            if (attachment.kind === "error") {
                throw new Error(attachment.message);
            }
        },

        async renameSession(sessionId, name) {
            const existing = entries.get(sessionId);
            if (existing !== undefined) {
                const attachment = await waitForAttachment(existing.store);
                if (attachment.kind === "attached") {
                    await existing.store.actions.sendCommand({ name, type: "set_session_name" });
                    return;
                }
            }
            // Server requires an attached slot for `session:command`; attach transiently when unpooled or inactive.
            await options.client.attachSession(sessionId);
            try {
                await options.client.sendSessionCommand(sessionId, { name, type: "set_session_name" });
            } finally {
                const activeKind = entries.get(sessionId)?.store.store.getState().attachment.kind;
                if (activeKind !== "attached" && activeKind !== "attaching" && activeKind !== "hydrating") {
                    void options.client.detachSession(sessionId).catch(() => {});
                }
            }
        },

        retainVisibility(sessionId) {
            const prevCount = visibilityCounts.get(sessionId) ?? 0;
            visibilityCounts.set(sessionId, prevCount + 1);
            if (prevCount === 0) {
                attachInternal(sessionId);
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
                for (const [id, count] of visibilityCounts) {
                    if (count > 0) {
                        attachInternal(id);
                    }
                }
            }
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
