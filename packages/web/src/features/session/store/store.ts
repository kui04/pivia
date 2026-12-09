import type { HostId, SessionTranscriptQuery } from "@pivia/protocol";

import { subscribeWithSelector } from "zustand/middleware";
import { createStore } from "zustand/vanilla";

import type { InlineSessionTranscript } from "@/core/cache";

import { isAbortError } from "@/core/api";
import { Logger } from "@/core/logger";
import { createLatestWins } from "@/shared/utils/latest-wins";

import type { SessionActions, SessionData, SessionStoreOptions, SessionTranscriptState } from "./types";

import {
    applyCachedSessionSnapshot,
    applyInlineTranscript,
    isInlineTranscript,
    reduceSessionStreamMessage,
} from "./reducer";

/** Per-session state store and imperative actions returned by {@link createSessionStore}. */
export type SessionStore = ReturnType<typeof createSessionStore>;

/**
 * Create an isolated vanilla store for one session.
 *
 * Keeping each session in its own `StoreApi` prevents high-frequency streaming deltas in one panel
 * from notifying subscribers of unrelated panels or the workspace sidebar.
 */
export function createSessionStore(options: SessionStoreOptions) {
    const initialState = createInitialSessionState(options.sessionId);
    const latestOp = createLatestWins();

    let activeHostId: HostId | null = null;

    const store = createStore<SessionData>()(subscribeWithSelector(() => initialState));
    const set = store.setState;
    const get = store.getState;

    const fetchTranscript = async (forceFull: boolean): Promise<void> => {
        const hostId = activeHostId;
        if (hostId === null) {
            return;
        }
        const { opId, signal } = latestOp.begin();
        const current = get();
        const cursor = forceFull ? undefined : buildResumeCursor(current.transcript);

        if (current.transcript.kind === "loaded") {
            set({
                transcript: {
                    ...current.transcript,
                    sync: { kind: "fetching" },
                },
            });
        }

        try {
            const transcript = await options.client.getTranscript(current.sessionId, cursor, { signal });
            if (!latestOp.isCurrent(opId) || !isInlineTranscript(transcript)) {
                return;
            }
            set((state) => ({
                transcript: applyInlineTranscript(state.transcript, transcript),
            }));
            void persistInlineTranscript(hostId, get().sessionId, transcript);
        } catch (error) {
            if (!latestOp.isCurrent(opId) || isAbortError(error)) {
                return;
            }
            const message =
                error instanceof Error && error.message.length > 0 ? error.message : "Failed to load transcript.";
            set((state) =>
                state.transcript.kind === "loaded"
                    ? {
                          transcript: {
                              ...state.transcript,
                              sync: { kind: "error", message },
                          },
                      }
                    : {
                          attachment: { kind: "error", message },
                      },
            );
        } finally {
            latestOp.finish(opId);
        }
    };

    const persistInlineTranscript = async (
        hostId: HostId,
        sessionId: SessionData["sessionId"],
        transcript: InlineSessionTranscript,
    ): Promise<void> => {
        if (options.cache === undefined) {
            return;
        }
        try {
            const result = await options.cache.applyTranscript(hostId, sessionId, transcript);
            if (result.kind === "cursor_mismatch" && activeHostId === hostId && get().sessionId === sessionId) {
                void fetchTranscript(true);
            }
        } catch (error) {
            Logger.warn("Failed to persist session transcript to cache", error);
        }
    };

    const actions: SessionActions = {
        acknowledgeEditorText(sequence) {
            set((state) =>
                state.editorText !== null && state.editorText.sequence === sequence ? { editorText: null } : state,
            );
        },

        async attach(hostId) {
            activeHostId = hostId;
            const { opId } = latestOp.begin();

            set({ attachment: { kind: "hydrating" } });

            if (options.cache !== undefined && get().transcript.kind === "empty") {
                try {
                    const cached = await options.cache.readSession(hostId, get().sessionId);
                    if (!latestOp.isCurrent(opId)) {
                        return;
                    }
                    if (cached.kind === "hit") {
                        set((state) => ({
                            transcript: applyCachedSessionSnapshot(state.transcript, cached.value),
                        }));
                    }
                } catch (error) {
                    Logger.warn("Failed to hydrate session transcript cache", error);
                }
            }

            if (!latestOp.isCurrent(opId)) {
                return;
            }

            set({ attachment: { kind: "attaching" } });
            const cursor = buildResumeCursor(get().transcript);

            try {
                const response = await options.client.attachSession(get().sessionId, cursor);
                if (!latestOp.isCurrent(opId)) {
                    return;
                }
                actions.handleStreamMessage({
                    sessionId: response.snapshot.sessionId,
                    snapshot: response.snapshot,
                    type: "session:snapshot",
                });
            } catch (error) {
                if (!latestOp.isCurrent(opId) || isAbortError(error)) {
                    return;
                }
                const message =
                    error instanceof Error && error.message.length > 0 ? error.message : "Failed to attach session.";
                set({ attachment: { kind: "error", message } });
            } finally {
                latestOp.finish(opId);
            }
        },

        attachSnapshot(hostId, snapshot) {
            activeHostId = hostId;
            latestOp.cancel();
            actions.handleStreamMessage({
                sessionId: snapshot.sessionId,
                snapshot,
                type: "session:snapshot",
            });
        },

        async detach() {
            latestOp.cancel();
            activeHostId = null;
            try {
                await options.client.detachSession(get().sessionId);
            } catch {
                // Detach is best-effort when the socket is already closing or disconnected.
            }
        },

        dismissNotices(ids) {
            if (ids.length === 0) {
                return;
            }
            const idSet = new Set(ids);
            set((state) => {
                const next = state.notices.filter((notice) => !idSet.has(notice.id));
                return next.length === state.notices.length ? state : { notices: next };
            });
        },

        handleStreamMessage(message) {
            const prev = get();
            const { needsTranscriptFetch, patch } = reduceSessionStreamMessage(prev, message);
            if (Object.keys(patch).length > 0) {
                set(patch);
            }

            if (message.type === "session:replaced") {
                options.onReplaced?.(message.sessionId, message.nextSessionId);
                return;
            }

            if (needsTranscriptFetch) {
                void fetchTranscript(false);
                return;
            }

            const hostId = activeHostId;
            if (hostId === null) {
                return;
            }
            if (message.type === "session:snapshot" && isInlineTranscript(message.snapshot.transcript)) {
                void persistInlineTranscript(hostId, message.snapshot.sessionId, message.snapshot.transcript);
            } else if (message.type === "session:transcript" && isInlineTranscript(message.transcript)) {
                void persistInlineTranscript(hostId, get().sessionId, message.transcript);
            }
        },

        retryTranscriptFetch() {
            return fetchTranscript(false);
        },

        sendCommand(command) {
            return options.client.sendSessionCommand(get().sessionId, command);
        },

        sendUiResponse(response) {
            return options.client.sendSessionUiResponse(get().sessionId, response);
        },

        setEditorText(text) {
            set((state) => ({
                editorText: {
                    sequence: (state.editorText?.sequence ?? 0) + 1,
                    text,
                },
            }));
        },
    };

    return { actions, store };
}

function buildResumeCursor(transcript: SessionTranscriptState): SessionTranscriptQuery | undefined {
    if (transcript.kind !== "loaded") {
        return undefined;
    }
    const lastEntry = transcript.entries.at(-1);
    if (lastEntry === undefined) {
        return undefined;
    }
    return {
        entriesVersion: transcript.entriesVersion,
        since: lastEntry.id,
    };
}

/** Build the initial reactive state for a newly pooled session store. */
function createInitialSessionState(sessionId: SessionData["sessionId"]): SessionData {
    return {
        attachment: { kind: "hydrating" },
        editorText: null,
        extensionError: null,
        notices: [],
        runtime: null,
        sessionId,
        transcript: { kind: "empty" },
    };
}
