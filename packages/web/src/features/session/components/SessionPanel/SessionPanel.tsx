import type {
    SessionCommand,
    SessionExtensionError,
    SessionId,
    SessionUiResponse,
    SessionUiState,
} from "@pivia/protocol";

import { Button, LoadingIndicator } from "@components";
import {
    type DragEvent,
    type DragEventHandler,
    memo,
    type ReactElement,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import type { CachedSessionEntry } from "@/core/cache";

import { showError, showInfo, showWarning, toastManager } from "@/core/toast";
import { type FrameCoalesceOptions, useFrameCoalescedValue } from "@/shared/hooks";
import { Clipboard, cn } from "@/shared/utils";

import { SessionProvider, useSessionActions, useSessionStore } from "../../context";
import {
    createTranscriptRowBuilder,
    type LiveToolExecutionState,
    projectSessionTranscript,
    type SessionLiveActivity,
    type SessionNotice,
    type SessionRuntimeSnapshot,
    type SessionStore,
    type TranscriptItem,
} from "../../store";
import { assertNever } from "../../store/transcript-helpers";
import { Composer, type ComposerNotice } from "../Composer";
import { ExtensionUiChrome, ExtensionUiPrompt } from "../ExtensionUi";
import { SessionTreeDialog } from "../SessionTreeDialog";
import { Topbar, type TopbarSessionInfo } from "../Topbar";
import { collectQueuedEntries, type QueuedEntry, Transcript } from "../Transcript";
import styles from "./SessionPanel.module.css";
import { selectSessionPanelStageView } from "./stage";

/** Workspace-owned header metadata and pane callbacks forwarded into {@link Topbar}. */
export interface SessionPanelHeaderProps {
    readonly closing?: boolean | undefined;
    readonly draggable?: boolean | undefined;
    readonly focused?: boolean | undefined;
    readonly headingLevel?: 1 | 2 | undefined;
    readonly onClosePanel?: (() => void) | undefined;
    readonly onCompactSession?: ((id: SessionId) => void) | undefined;
    readonly onCopySessionId?: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly onDetachSession?: ((id: SessionId) => void) | undefined;
    readonly onDragEnd?: DragEventHandler<HTMLElement> | undefined;
    readonly onDragStart?: ((event: DragEvent<HTMLElement>) => void) | undefined;
    readonly onReattachSession?: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly onRenameSession?: ((id: SessionId) => void) | undefined;
    readonly onToggleSidebar: () => void;
    readonly panelCount?: number | undefined;
    readonly session?: null | TopbarSessionInfo | undefined;
    readonly showSidebarToggle?: boolean | undefined;
    readonly sidebarExpanded: boolean;
    readonly sidebarHasPopup?: boolean | undefined;
}

/** Props for {@link SessionPanel}. */
export interface SessionPanelProps {
    readonly branchPending?: boolean | undefined;
    readonly className?: string | undefined;
    readonly header?: SessionPanelHeaderProps | undefined;
    readonly onBranchSession?: ((entryId: string, position: "at" | "before") => Promise<void> | void) | undefined;
    readonly onFocus?: (() => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly onRetryAttach?: ((sessionId: SessionId) => Promise<void> | void) | undefined;
    readonly sessionId: null | SessionId;
    readonly socketConnected?: boolean | undefined;
    /** Optional standalone store for tests and Storybook; omit inside {@link SessionPoolProvider}. */
    readonly store?: SessionStore | undefined;
}

interface CoalescedLiveStreamInput {
    readonly liveMessage: SessionRuntimeSnapshot["liveMessage"];
    readonly liveToolExecutions: Readonly<Record<string, LiveToolExecutionState>>;
    readonly runtimeActive: boolean;
}

const EMPTY_ENTRIES: readonly CachedSessionEntry[] = [];
const EMPTY_LIVE_TOOLS: Readonly<Record<string, LiveToolExecutionState>> = {};
const EMPTY_QUEUE: string[] = [];
const EMPTY_QUEUED_ENTRIES: readonly QueuedEntry[] = [];
const EMPTY_UI_STATE: SessionUiState = { statuses: [], title: null, widgets: [] };
const IDLE_ACTIVITY: SessionLiveActivity = { kind: "idle" };
const WORKING_ACTIVITY: SessionLiveActivity = { kind: "working" };

const LIVE_STREAM_COALESCE_OPTIONS: FrameCoalesceOptions<CoalescedLiveStreamInput> = {
    flushImmediately: shouldFlushLiveStreamInput,
};

const NOOP = (): void => {};
const REJECT_DISCONNECTED_COMMAND = (): Promise<never> => Promise.reject(new Error("No active session selected."));

/**
 * Full session workspace panel composing Topbar, Transcript stage, Composer, Extension UI, and
 * SessionTreeDialog around {@link SessionProvider}.
 */
export const SessionPanel = memo(SessionPanelOuter);

/** Subscribe to transcript & streaming slices without re-rendering Topbar or Composer on tokens. */
function ConnectedTranscriptStage({
    clearingQueue,
    onClearQueue,
    onOpenLink,
    onRetryAttach,
}: {
    readonly clearingQueue: boolean;
    readonly onClearQueue?: (() => void) | undefined;
    readonly onOpenLink: (href: string) => void;
    readonly onRetryAttach?: ((sessionId: SessionId) => Promise<void> | void) | undefined;
}): ReactElement {
    const actions = useSessionActions();
    const sessionId = useSessionStore((state) => state.sessionId);
    const attachment = useSessionStore((state) => state.attachment);
    const transcript = useSessionStore((state) => state.transcript);
    const runtimeState = useSessionStore((state) => state.runtime?.state ?? null);
    const liveMessage = useSessionStore((state) => state.runtime?.liveMessage ?? null);
    const liveToolExecutions = useSessionStore((state) => state.runtime?.liveToolExecutions ?? EMPTY_LIVE_TOOLS);
    const liveActivity = useSessionStore((state) => state.runtime?.liveActivity);
    const activityNotice = useSessionStore((state) => state.runtime?.activityNotice ?? null);

    const terminalStatus = attachment.kind === "error" || attachment.kind === "closed";
    const connectedRuntime = attachment.kind === "attached";
    const steeringMessages = runtimeState?.steeringMessages ?? EMPTY_QUEUE;
    const followUpMessages = runtimeState?.followUpMessages ?? EMPTY_QUEUE;
    const hasLiveStream = connectedRuntime && (runtimeState?.isStreaming === true || liveMessage !== null);
    const effectiveActivity: SessionLiveActivity = terminalStatus
        ? IDLE_ACTIVITY
        : liveActivity !== undefined && liveActivity.kind !== "idle"
          ? liveActivity
          : hasLiveStream
            ? WORKING_ACTIVITY
            : IDLE_ACTIVITY;
    const effectiveNotice = terminalStatus ? null : activityNotice;

    const queuedEntries = useMemo(
        () => (connectedRuntime ? collectQueuedEntries({ followUpMessages, steeringMessages }) : EMPTY_QUEUED_ENTRIES),
        [connectedRuntime, followUpMessages, steeringMessages],
    );

    const rawLiveInput = useMemo<CoalescedLiveStreamInput>(
        () => ({ liveMessage, liveToolExecutions, runtimeActive: hasLiveStream }),
        [hasLiveStream, liveMessage, liveToolExecutions],
    );
    const liveInput = useFrameCoalescedValue(rawLiveInput, LIVE_STREAM_COALESCE_OPTIONS);

    const entries = transcript.kind === "loaded" ? transcript.entries : EMPTY_ENTRIES;
    const leafId = transcript.kind === "loaded" ? transcript.leafId : null;

    const projectedItems = useMemo(() => projectSessionTranscript(entries, { leafId }), [entries, leafId]);

    const rowBuilder = useMemo(() => createTranscriptRowBuilder(), []);
    const transcriptItems: readonly TranscriptItem[] = useMemo(
        () =>
            rowBuilder.build(projectedItems, {
                liveMessage: liveInput.liveMessage,
                liveToolExecutions: liveInput.liveToolExecutions,
                runtimeActive: liveInput.runtimeActive,
            }),
        [liveInput, projectedItems, rowBuilder],
    );

    const stageView = selectSessionPanelStageView({
        attachment,
        hasLiveStream,
        transcript,
    });

    const handleRetryTranscript = useCallback(() => {
        void actions.retryTranscriptFetch();
    }, [actions]);

    const handleRetryAttach = useCallback(() => {
        void Promise.resolve(onRetryAttach?.(sessionId));
    }, [onRetryAttach, sessionId]);

    const transcriptSyncError = stageView.kind === "transcript" ? stageView.syncError : null;
    const isAttachmentRetryError =
        attachment.kind === "error" && transcript.kind === "loaded" && transcript.sync.kind !== "error";

    useEffect(() => {
        if (transcriptSyncError === null) {
            return undefined;
        }
        let active = true;
        const toastId = `transcript-sync-error-${sessionId}`;
        // Defer toast emission past the commit phase so a sibling or ancestor ToastProvider has subscribed before add() runs.
        queueMicrotask(() => {
            if (!active) {
                return;
            }
            showError({
                action: {
                    label: "Retry",
                    onClick: () => {
                        if (isAttachmentRetryError && onRetryAttach !== undefined) {
                            void Promise.resolve(onRetryAttach(sessionId));
                            return;
                        }
                        void actions.retryTranscriptFetch();
                    },
                },
                description: transcriptSyncError,
                id: toastId,
                title: isAttachmentRetryError ? "Session connection lost" : "Transcript sync failed",
            });
        });
        return () => {
            active = false;
            toastManager.close(toastId);
        };
    }, [actions, isAttachmentRetryError, onRetryAttach, sessionId, transcriptSyncError]);

    switch (stageView.kind) {
        case "empty":
            return (
                <div className={styles.centered}>
                    <h2 className={styles.title}>Empty session</h2>
                    <p className={styles.text}>This session has no messages yet.</p>
                </div>
            );
        case "loading":
            return (
                <div className={styles.centered}>
                    <LoadingIndicator label="Loading session" size={24} />
                </div>
            );
        case "syncError":
            return (
                <div className={styles.centered} role="alert">
                    <h2 className={styles.title}>Cannot load the transcript</h2>
                    <p className={styles.text}>{stageView.message}</p>
                    <div className={styles.actions}>
                        <Button onClick={handleRetryTranscript} type="button" variant="secondary">
                            Retry
                        </Button>
                    </div>
                </div>
            );
        case "terminalError":
            return (
                <div className={styles.centered} role="alert">
                    <h2 className={styles.title}>{stageView.closed ? "Session closed" : "Connection lost"}</h2>
                    <p className={styles.text}>{stageView.message}</p>
                    {!stageView.closed && onRetryAttach !== undefined ? (
                        <div className={styles.actions}>
                            <Button onClick={handleRetryAttach} type="button" variant="secondary">
                                Retry
                            </Button>
                        </div>
                    ) : null}
                </div>
            );
        case "transcript":
            return (
                <Transcript
                    activityNotice={effectiveNotice}
                    className={styles.transcript}
                    clearingQueue={clearingQueue}
                    droppedLeadingEntries={rowBuilder.droppedLeadingEntries}
                    edgeFade={false}
                    items={transcriptItems}
                    key={sessionId}
                    liveActivity={effectiveActivity}
                    onClearQueue={onClearQueue}
                    onOpenLink={onOpenLink}
                    queuedEntries={queuedEntries}
                />
            );
        default:
            return assertNever(stageView);
    }
}

function defaultOpenLink(href: string): void {
    window.open(href, "_blank", "noopener,noreferrer");
}

function EmptySessionPanel({
    className,
    header,
    onFocus,
}: {
    readonly className?: string | undefined;
    readonly header?: SessionPanelHeaderProps | undefined;
    readonly onFocus?: (() => void) | undefined;
}): ReactElement {
    return (
        <section
            aria-label="No session selected"
            className={cn(styles.panel, className)}
            onFocusCapture={onFocus}
            onPointerDownCapture={onFocus}
        >
            <Topbar
                focused={header?.focused}
                headingLevel={header?.headingLevel}
                onClosePanel={header?.onClosePanel}
                onToggleSidebar={header?.onToggleSidebar ?? NOOP}
                panelCount={header?.panelCount}
                session={null}
                showSidebarToggle={header?.showSidebarToggle ?? false}
                sidebarExpanded={header?.sidebarExpanded ?? false}
                sidebarHasPopup={header?.sidebarHasPopup}
            />
            <div className={styles.stage}>
                <div className={styles.centered}>
                    <h2 className={styles.title}>Select a session</h2>
                    <p className={styles.text}>Choose a session from the sidebar or create a new one.</p>
                </div>
            </div>
            <div className={styles.composerBand}>
                <div aria-hidden="true" className={styles.composerFade} />
                <div className={styles.composerColumn}>
                    <Composer
                        config={null}
                        connected={false}
                        onSendCommand={REJECT_DISCONNECTED_COMMAND}
                        state={null}
                    />
                </div>
            </div>
        </section>
    );
}

function reportNotice(notice: SessionNotice): void {
    if (notice.level === "error") {
        showError({ id: notice.id, title: notice.message });
        return;
    }
    if (notice.level === "warning") {
        showWarning({ id: notice.id, title: notice.message });
        return;
    }
    showInfo({ id: notice.id, title: notice.message });
}

function SessionPanelBody({
    branchPending,
    className,
    header,
    onBranchSession,
    onFocus,
    onOpenLink,
    onRetryAttach,
    socketConnected,
}: {
    readonly branchPending?: boolean | undefined;
    readonly className?: string | undefined;
    readonly header?: SessionPanelHeaderProps | undefined;
    readonly onBranchSession?: ((entryId: string, position: "at" | "before") => Promise<void> | void) | undefined;
    readonly onFocus?: (() => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly onRetryAttach?: ((sessionId: SessionId) => Promise<void> | void) | undefined;
    readonly socketConnected: boolean;
}): ReactElement {
    const actions = useSessionActions();
    const sessionId = useSessionStore((state) => state.sessionId);
    const attachment = useSessionStore((state) => state.attachment);
    const runtime = useSessionStore((state) => state.runtime);
    const transcript = useSessionStore((state) => state.transcript);
    const editorText = useSessionStore((state) => state.editorText);
    const notices = useSessionStore((state) => state.notices);
    const extensionError = useSessionStore((state) => state.extensionError);

    const [treeOpen, setTreeOpen] = useState(false);
    const [promptMinimized, setPromptMinimized] = useState(false);
    const [answeringPromptId, setAnsweringPromptId] = useState<null | string>(null);
    const [promptError, setPromptError] = useState<null | string>(null);
    const [clearingQueue, setClearingQueue] = useState(false);

    const lastExtensionErrorRef = useRef<null | SessionExtensionError>(null);
    const promptIdRef = useRef<string | undefined>(undefined);

    const paneFocused = header?.focused ?? true;
    const composerConnected = socketConnected && attachment.kind === "attached";
    const pendingUiRequests = runtime?.pendingUiRequests ?? [];
    const prompt = pendingUiRequests[0];
    const promptId = prompt?.id;
    const uiState = runtime?.ui ?? EMPTY_UI_STATE;
    const entries = transcript.kind === "loaded" ? transcript.entries : EMPTY_ENTRIES;
    const leafId = transcript.kind === "loaded" ? transcript.leafId : null;

    const [trackedPromptId, setTrackedPromptId] = useState<string | undefined>(promptId);
    if (trackedPromptId !== promptId) {
        setTrackedPromptId(promptId);
        setPromptMinimized(false);
        setAnsweringPromptId(null);
        setPromptError(null);
    }
    if (answeringPromptId !== null && !composerConnected) {
        setAnsweringPromptId(null);
    }

    useEffect(() => {
        promptIdRef.current = promptId;
    }, [promptId]);

    // Drain one-way extension notices into the app toast stack once per batch.
    useEffect(() => {
        if (notices.length === 0) {
            return undefined;
        }
        let active = true;
        queueMicrotask(() => {
            if (!active) {
                return;
            }
            for (const notice of notices) {
                reportNotice(notice);
            }
            actions.dismissNotices(notices.map((notice) => notice.id));
        });
        return () => {
            active = false;
        };
    }, [actions, notices]);

    useEffect(() => {
        if (extensionError === null || extensionError === lastExtensionErrorRef.current) {
            return undefined;
        }
        let active = true;
        queueMicrotask(() => {
            if (!active) {
                return;
            }
            lastExtensionErrorRef.current = extensionError;
            showError({
                description: extensionError.error,
                id: `extension-error-${sessionId}-${extensionError.event}`,
                title: extensionError.extensionPath || "Extension error",
            });
        });
        return () => {
            active = false;
        };
    }, [extensionError, sessionId]);

    useEffect(() => {
        if (!paneFocused || uiState.title === null) {
            return undefined;
        }
        const previousTitle = document.title;
        document.title = uiState.title;
        return () => {
            document.title = previousTitle;
        };
    }, [paneFocused, uiState.title]);

    const handleSendCommand = useCallback(
        async (command: SessionCommand): Promise<Record<string, unknown>> => {
            const response = await actions.sendCommand(command);
            return { result: response.result };
        },
        [actions],
    );

    const handleComposerNotify = useCallback((notice: ComposerNotice) => {
        if (notice.tone === "error") {
            showError({ description: notice.message, id: "composer-error", title: "Composer error" });
            return;
        }
        if (notice.tone === "warning") {
            showWarning({ id: "composer-warning", title: notice.message });
            return;
        }
        showInfo({ id: "composer-info", title: notice.message });
    }, []);

    const handleCompactSession = useCallback(
        (id: SessionId) => {
            if (header?.onCompactSession !== undefined) {
                header.onCompactSession(id);
                return;
            }
            if (!composerConnected) {
                return;
            }
            void actions.sendCommand({ type: "compact" }).catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: "compact-error",
                    title: "Cannot compact session",
                });
            });
        },
        [actions, composerConnected, header],
    );

    const handleCopySessionId = useCallback(
        (id: SessionId) => {
            if (header?.onCopySessionId !== undefined) {
                return header.onCopySessionId(id);
            }
            return Clipboard.copy(id)
                .then(() => {
                    showInfo({ id: "copy-session-id", title: "Session ID copied" });
                })
                .catch((error: unknown) => {
                    showError({
                        description: error instanceof Error ? error.message : String(error),
                        id: "copy-session-id-error",
                        title: "Cannot copy session ID",
                    });
                });
        },
        [header],
    );

    const handleClearQueue = useCallback(() => {
        if (!composerConnected || clearingQueue) {
            return;
        }
        setClearingQueue(true);
        void actions
            .sendCommand({ type: "clear_queue" })
            .catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: "clear-queue",
                    title: "Cannot clear queue",
                });
            })
            .finally(() => {
                setClearingQueue(false);
            });
    }, [actions, clearingQueue, composerConnected]);

    const handlePromptReply = useCallback(
        (reply: SessionUiResponse) => {
            if (prompt === undefined || answeringPromptId === prompt.id) {
                return;
            }
            const requestId = prompt.id;
            setAnsweringPromptId(requestId);
            setPromptError(null);
            void actions.sendUiResponse(reply).catch((error: unknown) => {
                setAnsweringPromptId((current) => (current === requestId ? null : current));
                if (promptIdRef.current === requestId) {
                    setPromptError(error instanceof Error ? error.message : String(error));
                }
            });
        },
        [actions, answeringPromptId, prompt],
    );

    const handleOpenTree = useCallback(() => {
        setTreeOpen(true);
    }, []);

    const handleCopyEntry = useCallback(() => {
        showInfo({ id: "copy-tree-entry", title: "Entry text copied" });
    }, []);

    const sessionInfo: TopbarSessionInfo = header?.session ?? {
        cwd: "",
        id: sessionId,
        title: sessionId,
    };
    const resolvedOpenLink = onOpenLink ?? defaultOpenLink;

    return (
        <section
            aria-label={sessionInfo.title}
            className={cn(styles.panel, className)}
            onFocusCapture={onFocus}
            onPointerDownCapture={onFocus}
        >
            <Topbar
                closing={header?.closing}
                compacting={composerConnected && runtime?.state.isCompacting === true}
                draggable={header?.draggable}
                entries={entries}
                focused={paneFocused}
                headingLevel={header?.headingLevel}
                onClosePanel={header?.onClosePanel}
                onCompactSession={handleCompactSession}
                onCopySessionId={handleCopySessionId}
                onDetachSession={header?.onDetachSession}
                onDragEnd={header?.onDragEnd}
                onDragStart={header?.onDragStart}
                onOpenTree={handleOpenTree}
                onReattachSession={header?.onReattachSession}
                onRenameSession={header?.onRenameSession}
                onToggleSidebar={header?.onToggleSidebar ?? NOOP}
                panelCount={header?.panelCount}
                runtimeReady={composerConnected}
                session={sessionInfo}
                showSidebarToggle={header?.showSidebarToggle ?? false}
                sidebarExpanded={header?.sidebarExpanded ?? false}
                sidebarHasPopup={header?.sidebarHasPopup}
                state={runtime?.state ?? null}
            />
            <div className={styles.stage}>
                <ConnectedTranscriptStage
                    clearingQueue={clearingQueue}
                    onClearQueue={composerConnected ? handleClearQueue : undefined}
                    onOpenLink={resolvedOpenLink}
                    onRetryAttach={onRetryAttach}
                />
            </div>
            <div className={styles.composerBand}>
                <div aria-hidden="true" className={styles.composerFade} />
                <div className={styles.composerColumn}>
                    <div className={styles.composerStack}>
                        <ExtensionUiChrome uiState={uiState} />
                        <Composer
                            config={runtime?.config ?? null}
                            connected={composerConnected}
                            editorTextRequest={editorText}
                            extensionPrompt={
                                pendingUiRequests.length === 0
                                    ? undefined
                                    : {
                                          count: pendingUiRequests.length,
                                          onOpen: () => {
                                              setPromptMinimized(false);
                                          },
                                          reason: "Waiting for an extension answer.",
                                      }
                            }
                            key={sessionId}
                            onEditorTextApplied={actions.acknowledgeEditorText}
                            onNotify={handleComposerNotify}
                            onSendCommand={handleSendCommand}
                            state={runtime?.state ?? null}
                        />
                    </div>
                </div>
            </div>
            <SessionTreeDialog
                branchPending={branchPending}
                entries={entries}
                leafId={leafId}
                onBranchSession={onBranchSession}
                onCopyEntry={handleCopyEntry}
                onOpenChange={setTreeOpen}
                open={treeOpen}
                sessionTitle={sessionInfo.title}
            />
            {prompt === undefined ? null : (
                <ExtensionUiPrompt
                    error={promptError}
                    key={prompt.id}
                    onMinimize={() => {
                        setPromptMinimized(true);
                    }}
                    onReply={handlePromptReply}
                    open={paneFocused && !promptMinimized}
                    pending={answeringPromptId === prompt.id || !composerConnected}
                    request={prompt}
                />
            )}
        </section>
    );
}

function SessionPanelOuter({
    branchPending,
    className,
    header,
    onBranchSession,
    onFocus,
    onOpenLink,
    onRetryAttach,
    sessionId,
    socketConnected = true,
    store,
}: SessionPanelProps): ReactElement {
    if (store !== undefined) {
        return (
            <SessionProvider store={store}>
                <SessionPanelBody
                    branchPending={branchPending}
                    className={className}
                    header={header}
                    onBranchSession={onBranchSession}
                    onFocus={onFocus}
                    onOpenLink={onOpenLink}
                    onRetryAttach={onRetryAttach}
                    socketConnected={socketConnected}
                />
            </SessionProvider>
        );
    }

    if (sessionId === null) {
        return <EmptySessionPanel className={className} header={header} onFocus={onFocus} />;
    }

    return (
        <SessionProvider
            fallback={<EmptySessionPanel className={className} header={header} onFocus={onFocus} />}
            sessionId={sessionId}
        >
            <SessionPanelBody
                branchPending={branchPending}
                className={className}
                header={header}
                onBranchSession={onBranchSession}
                onFocus={onFocus}
                onOpenLink={onOpenLink}
                onRetryAttach={onRetryAttach}
                socketConnected={socketConnected}
            />
        </SessionProvider>
    );
}

function shouldFlushLiveStreamInput(prev: CoalescedLiveStreamInput, next: CoalescedLiveStreamInput): boolean {
    if (prev.runtimeActive !== next.runtimeActive || prev.liveMessage !== next.liveMessage) {
        if (
            prev.liveMessage?.timestamp !== next.liveMessage?.timestamp ||
            (prev.liveMessage === null) !== (next.liveMessage === null)
        ) {
            return true;
        }
    }
    const prevKeys = Object.keys(prev.liveToolExecutions);
    const nextKeys = Object.keys(next.liveToolExecutions);
    if (prevKeys.length !== nextKeys.length) {
        return true;
    }
    for (const toolId of nextKeys) {
        if (prev.liveToolExecutions[toolId]?.kind !== next.liveToolExecutions[toolId]?.kind) {
            return true;
        }
    }
    return false;
}
