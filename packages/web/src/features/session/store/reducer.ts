import type {
    SessionEvent,
    SessionSnapshot,
    SessionStreamMessage,
    SessionTranscript,
    SessionUiDialogRequest,
    SessionUiState,
    SessionUiStatus,
    SessionUiWidget,
} from "@pivia/protocol";

import type { CachedSessionEntry, CachedSessionSnapshot, InlineSessionTranscript } from "@/core/cache";

import type { LiveToolExecutionResult, LiveToolExecutionState } from "../model/tool-details";
import type {
    SessionActivityNotice,
    SessionData,
    SessionLiveActivity,
    SessionNotice,
    SessionRuntimeSnapshot,
    SessionTranscriptState,
} from "./types";

import { toToolArguments, toToolResultBlocks } from "../model/tool-details";
import { isRecord, readNonNegativeNumber } from "../model/transcript-helpers";

const EMPTY_LIVE_TOOL_EXECUTIONS: Readonly<Record<string, LiveToolExecutionState>> = {};

/** Inputs of {@link applyActivityEvent}. */
interface ActivityEventInput {
    readonly event: SessionEvent;
    readonly prevActivity: SessionLiveActivity;
    readonly prevNotice: null | SessionActivityNotice;
    readonly stateSummary: SessionRuntimeSnapshot["state"];
}

type SessionLiveMessage = NonNullable<SessionSnapshot["liveMessage"]>;

/**
 * Pure transition result produced by {@link reduceSessionStreamMessage}.
 *
 * Keeps side effects (such as HTTP transcript fetches or cache writes) declarative so the reducer
 * stays 100% pure and Node-testable without mocks.
 */
interface SessionStreamReduction {
    readonly needsTranscriptFetch: boolean;
    readonly patch: Partial<SessionData>;
}

type SessionUiRequest = Extract<SessionStreamMessage, { type: "session:ui-request" }>["request"];

const NO_CHANGE: SessionStreamReduction = statePatch({});

/** Next live activity and banner notice after one agent/summary event. */
interface ActivityTransition {
    readonly activity: SessionLiveActivity;
    readonly notice: null | SessionActivityNotice;
}

/** Hydrate an empty transcript state from an IndexedDB {@link CachedSessionSnapshot}. */
export function applyCachedSessionSnapshot(
    current: SessionTranscriptState,
    snapshot: CachedSessionSnapshot,
): SessionTranscriptState {
    if (current.kind !== "empty") {
        return current;
    }
    return {
        entries: snapshot.entries,
        entriesVersion: snapshot.entriesVersion,
        kind: "loaded",
        leafId: snapshot.leafId,
        sync: { kind: "synced" },
    };
}

/** Merge a resolved inline transcript into the current {@link SessionTranscriptState}. */
export function applyInlineTranscript(
    current: SessionTranscriptState,
    transcript: InlineSessionTranscript,
): SessionTranscriptState {
    if (
        transcript.mode === "appended" &&
        current.kind === "loaded" &&
        current.entriesVersion === transcript.entriesVersion
    ) {
        const nextEntries =
            transcript.entries.data.length === 0 ? current.entries : [...current.entries, ...transcript.entries.data];
        return {
            entries: nextEntries,
            entriesVersion: transcript.entriesVersion,
            kind: "loaded",
            leafId: transcript.leafId,
            sync: { kind: "synced" },
        };
    }

    return {
        entries: transcript.entries.data,
        entriesVersion: transcript.entriesVersion,
        kind: "loaded",
        leafId: transcript.leafId,
        sync: { kind: "synced" },
    };
}

/** Narrow a wire {@link SessionTranscript} to an inline slice carrying entries. */
export function isInlineTranscript(transcript: SessionTranscript): transcript is InlineSessionTranscript {
    return transcript.entries.mode === "inline";
}

/**
 * Apply one multiplexed {@link SessionStreamMessage} to a session store's state.
 *
 * Switches exhaustively over every variant of {@link SessionStreamMessage} without a catch-all
 * `default` branch.
 */
export function reduceSessionStreamMessage(state: SessionData, message: SessionStreamMessage): SessionStreamReduction {
    switch (message.type) {
        case "session:closed":
            return statePatch({
                attachment: { kind: "closed", message: message.message },
            });

        case "session:event":
            return reduceSessionEvent(state, message.event);

        case "session:extension-error":
            return statePatch({
                extensionError: message.error,
            });

        case "session:replaced":
            return statePatch({
                sessionId: message.nextSessionId,
            });

        case "session:snapshot": {
            const { snapshot } = message;
            const transcriptUpdate = applyWireTranscript(state.transcript, snapshot.transcript);
            return {
                needsTranscriptFetch: transcriptUpdate.needsFetch,
                patch: {
                    attachment: { kind: "attached" },
                    extensionError: null,
                    runtime: {
                        activityNotice: null,
                        config: snapshot.config,
                        liveActivity: snapshotLiveActivity(snapshot.state),
                        liveMessage: snapshot.liveMessage,
                        liveToolExecutions: EMPTY_LIVE_TOOL_EXECUTIONS,
                        pendingUiRequests: snapshot.pendingUiRequests,
                        state: snapshot.state,
                        ui: snapshot.ui,
                    },
                    sessionId: snapshot.sessionId,
                    transcript: transcriptUpdate.transcript,
                },
            };
        }

        case "session:state": {
            if (state.runtime === null) {
                return NO_CHANGE;
            }
            const nextLiveTools =
                !message.state.isStreaming && state.runtime.liveToolExecutions !== undefined
                    ? pruneSettledAfterStream(state.runtime.liveToolExecutions)
                    : state.runtime.liveToolExecutions;
            const nextActivity = reconcileActivityWithState(
                state.runtime.liveActivity ?? snapshotLiveActivity(state.runtime.state),
                message.state,
            );
            return statePatch({
                runtime: {
                    ...state.runtime,
                    liveActivity: nextActivity,
                    liveToolExecutions: nextLiveTools,
                    state: message.state,
                },
            });
        }

        case "session:transcript": {
            const transcriptUpdate = applyWireTranscript(state.transcript, message.transcript);
            const nextLiveTools =
                state.runtime?.liveToolExecutions !== undefined && isInlineTranscript(message.transcript)
                    ? pruneSettledLiveTools(state.runtime.liveToolExecutions, message.transcript.entries.data)
                    : state.runtime?.liveToolExecutions;
            return {
                needsTranscriptFetch: transcriptUpdate.needsFetch,
                patch: {
                    ...(state.runtime !== null && nextLiveTools !== state.runtime.liveToolExecutions
                        ? { runtime: { ...state.runtime, liveToolExecutions: nextLiveTools } }
                        : {}),
                    transcript: transcriptUpdate.transcript,
                },
            };
        }

        case "session:ui-request":
            return reduceUiRequest(state, message.request);

        case "session:ui-resolved": {
            if (state.runtime === null) {
                return NO_CHANGE;
            }
            const nextPending = state.runtime.pendingUiRequests.filter((req) => req.id !== message.id);
            if (nextPending.length === state.runtime.pendingUiRequests.length) {
                return NO_CHANGE;
            }
            return statePatch({
                runtime: {
                    ...state.runtime,
                    pendingUiRequests: nextPending,
                },
            });
        }
    }
}

function applyActivityEvent({ event, prevActivity, prevNotice, stateSummary }: ActivityEventInput): ActivityTransition {
    const unchanged: ActivityTransition = { activity: prevActivity, notice: prevNotice };
    switch (event.type) {
        case "agent_end":
            if (!event.willRetry && isTurnActivityInFlight(prevActivity)) {
                return { activity: settledActivity(stateSummary), notice: prevNotice };
            }
            return unchanged;

        case "agent_settled":
            if (isTurnActivityInFlight(prevActivity)) {
                return { activity: settledActivity(stateSummary), notice: prevNotice };
            }
            return unchanged;

        case "agent_start":
            return { activity: { kind: "working" }, notice: null };

        case "auto_retry_end":
            if (event.success) {
                return {
                    activity: stateSummary.isStreaming ? { kind: "working" } : { kind: "idle" },
                    notice: null,
                };
            }
            return {
                activity: settledActivity(stateSummary),
                notice: {
                    message: `Retry failed after ${event.attempt} attempt${event.attempt === 1 ? "" : "s"}: ${event.finalError || "Unknown error"}`,
                    tone: "error",
                },
            };

        case "auto_retry_start":
            return {
                activity: retryingActivity(event, "turn"),
                notice: null,
            };

        case "compaction_end": {
            const activity: SessionLiveActivity = stateSummary.isStreaming ? { kind: "working" } : { kind: "idle" };
            let notice: null | SessionActivityNotice = null;
            if (event.aborted) {
                notice = {
                    message: event.reason === "manual" ? "Compaction cancelled" : "Auto-compaction cancelled",
                    tone: "status",
                };
            } else if (
                event.result === undefined &&
                typeof event.errorMessage === "string" &&
                event.errorMessage !== ""
            ) {
                notice = {
                    message: event.errorMessage,
                    tone: "error",
                };
            }
            return { activity, notice };
        }

        case "compaction_start":
            return { activity: { kind: "compacting", reason: event.reason }, notice: null };

        case "summarization_retry_attempt_start":
            return {
                activity:
                    event.source === "branchSummary"
                        ? { kind: "summarizingBranch" }
                        : { kind: "compacting", reason: event.reason },
                notice: null,
            };

        case "summarization_retry_finished":
            return prevActivity.kind === "summarizingBranch" ||
                (prevActivity.kind === "retrying" && prevActivity.scope === "summarization")
                ? { activity: { kind: "idle" }, notice: prevNotice }
                : unchanged;

        case "summarization_retry_scheduled":
            return {
                activity: retryingActivity(event, "summarization"),
                notice: null,
            };

        case "turn_start":
            return prevActivity.kind === "idle" || (prevActivity.kind === "retrying" && prevActivity.scope === "turn")
                ? { activity: { kind: "working" }, notice: prevNotice }
                : unchanged;

        default:
            return unchanged;
    }
}

function applyMessageUpdate(
    liveMessage: null | SessionLiveMessage,
    event: Extract<SessionEvent, { type: "message_update" }>,
): null | SessionLiveMessage {
    if (liveMessage === null) {
        return null;
    }
    const delta = event.assistantMessageEvent;
    const content = liveMessage.content.slice();

    switch (delta.type) {
        case "done":
            return delta.message;
        case "error":
            return delta.error;
        case "start":
        case "toolcall_delta":
            return { ...liveMessage, usage: event.usage };
        case "text_delta": {
            const existing = content[delta.contentIndex];
            content[delta.contentIndex] =
                existing?.type === "text"
                    ? { ...existing, text: existing.text + delta.delta }
                    : { text: delta.delta, type: "text" };
            return { ...liveMessage, content, usage: event.usage };
        }
        case "text_end": {
            const existing = content[delta.contentIndex];
            content[delta.contentIndex] =
                existing?.type === "text"
                    ? { ...existing, text: delta.content }
                    : { text: delta.content, type: "text" };
            return { ...liveMessage, content, usage: event.usage };
        }
        case "text_start":
            content[delta.contentIndex] = { text: "", type: "text" };
            return { ...liveMessage, content, usage: event.usage };
        case "thinking_delta": {
            const existing = content[delta.contentIndex];
            content[delta.contentIndex] =
                existing?.type === "thinking"
                    ? { ...existing, thinking: existing.thinking + delta.delta }
                    : { thinking: delta.delta, type: "thinking" };
            return { ...liveMessage, content, usage: event.usage };
        }
        case "thinking_end": {
            const existing = content[delta.contentIndex];
            content[delta.contentIndex] =
                existing?.type === "thinking"
                    ? { ...existing, thinking: delta.content }
                    : { thinking: delta.content, type: "thinking" };
            return { ...liveMessage, content, usage: event.usage };
        }
        case "thinking_start":
            content[delta.contentIndex] = { thinking: "", type: "thinking" };
            return { ...liveMessage, content, usage: event.usage };
        case "toolcall_end":
            content[delta.contentIndex] = delta.toolCall;
            return { ...liveMessage, content, usage: event.usage };
        case "toolcall_start":
            content[delta.contentIndex] = {
                arguments: {},
                id: delta.id,
                name: delta.toolName,
                type: "toolCall",
            };
            return { ...liveMessage, content, usage: event.usage };
    }
}

function applyToolExecutionEvent(
    liveTools: Readonly<Record<string, LiveToolExecutionState>>,
    event: SessionEvent,
): Readonly<Record<string, LiveToolExecutionState>> {
    // A nested call is rendered from its parent's result, so it never gets live state of its own.
    if (isNestedToolExecution(event)) {
        return liveTools;
    }
    switch (event.type) {
        case "agent_settled":
            return pruneSettledAfterStream(liveTools);

        case "tool_execution_end": {
            const existing = liveTools[event.toolCallId];
            return {
                ...liveTools,
                [event.toolCallId]: {
                    args: existing?.args ?? {},
                    durationMs: readNonNegativeNumber(event.durationMs),
                    isError: event.isError === true,
                    kind: "settled",
                    result: extractToolExecutionResult(event.result),
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                },
            };
        }

        case "tool_execution_start":
            return {
                ...liveTools,
                [event.toolCallId]: {
                    args: toToolArguments(event.args),
                    kind: "running",
                    partialResult: null,
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                },
            };

        case "tool_execution_update": {
            const existing = liveTools[event.toolCallId];
            const args =
                existing !== undefined && Object.keys(existing.args).length > 0
                    ? existing.args
                    : toToolArguments(event.args);
            return {
                ...liveTools,
                [event.toolCallId]: {
                    args,
                    kind: "running",
                    partialResult: extractToolExecutionResult(event.partialResult),
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                },
            };
        }

        default:
            return liveTools;
    }
}

function applyWireTranscript(
    current: SessionTranscriptState,
    transcript: SessionTranscript,
): { readonly needsFetch: boolean; readonly transcript: SessionTranscriptState } {
    if (!isInlineTranscript(transcript)) {
        if (current.kind === "loaded") {
            return {
                needsFetch: true,
                transcript: {
                    ...current,
                    sync: { kind: "fetching" },
                },
            };
        }
        return {
            needsFetch: true,
            transcript: current,
        };
    }

    return {
        needsFetch: false,
        transcript: applyInlineTranscript(current, transcript),
    };
}

function extractToolExecutionResult(raw: unknown): LiveToolExecutionResult {
    if (!isRecord(raw)) {
        return { content: [], details: undefined };
    }
    return {
        content: toToolResultBlocks(raw.content),
        details: raw.details,
    };
}

/** Whether a tool-execution event belongs to a call nested inside another tool call. */
function isNestedToolExecution(event: SessionEvent): boolean {
    if (
        event.type !== "tool_execution_end" &&
        event.type !== "tool_execution_start" &&
        event.type !== "tool_execution_update"
    ) {
        return false;
    }
    return typeof event.parentToolCallId === "string" && event.parentToolCallId !== "";
}

/** Whether a turn is still running or retrying, so `agent_end` and `agent_settled` must settle it. */
function isTurnActivityInFlight(activity: SessionLiveActivity): boolean {
    return activity.kind === "working" || (activity.kind === "retrying" && activity.scope === "turn");
}

function pruneSettledAfterStream(
    liveTools: Readonly<Record<string, LiveToolExecutionState>>,
): Readonly<Record<string, LiveToolExecutionState>> {
    return Object.keys(liveTools).length === 0 ? liveTools : EMPTY_LIVE_TOOL_EXECUTIONS;
}

function pruneSettledLiveTools(
    liveTools: Readonly<Record<string, LiveToolExecutionState>>,
    entries: readonly CachedSessionEntry[],
): Readonly<Record<string, LiveToolExecutionState>> {
    if (Object.keys(liveTools).length === 0) {
        return liveTools;
    }
    let next: null | Record<string, LiveToolExecutionState> = null;
    for (const entry of entries) {
        if (entry.type === "message" && entry.message.role === "toolResult") {
            const { toolCallId } = entry.message;
            if (typeof toolCallId === "string" && Object.prototype.hasOwnProperty.call(liveTools, toolCallId)) {
                next ??= { ...liveTools };
                delete next[toolCallId];
            }
        }
    }
    return next ?? liveTools;
}

function reconcileActivityWithState(
    current: SessionLiveActivity,
    state: SessionRuntimeSnapshot["state"],
): SessionLiveActivity {
    if (state.isCompacting) {
        return current.kind === "compacting" ? current : { kind: "compacting", reason: null };
    }
    if (state.isStreaming) {
        return current.kind === "idle" || current.kind === "compacting" ? { kind: "working" } : current;
    }
    return current.kind === "working" || current.kind === "compacting" ? { kind: "idle" } : current;
}

function reduceSessionEvent(state: SessionData, event: SessionEvent): SessionStreamReduction {
    if (state.runtime === null) {
        return NO_CHANGE;
    }

    const prevActivity = state.runtime.liveActivity ?? snapshotLiveActivity(state.runtime.state);
    const prevNotice = state.runtime.activityNotice ?? null;
    const prevLiveTools = state.runtime.liveToolExecutions ?? EMPTY_LIVE_TOOL_EXECUTIONS;

    const { activity: nextActivity, notice: nextNotice } = applyActivityEvent({
        event,
        prevActivity,
        prevNotice,
        stateSummary: state.runtime.state,
    });
    const nextLiveTools = applyToolExecutionEvent(prevLiveTools, event);

    let nextLiveMessage = state.runtime.liveMessage;
    switch (event.type) {
        case "agent_end":
            if (!event.willRetry) {
                nextLiveMessage = null;
            }
            break;

        case "agent_settled":
            nextLiveMessage = null;
            break;

        case "message_end":
            if (event.message.role === "assistant") {
                nextLiveMessage = null;
            }
            break;

        case "message_start":
            if (event.message.role === "assistant") {
                nextLiveMessage = event.message;
            }
            break;

        case "message_update":
            nextLiveMessage = applyMessageUpdate(state.runtime.liveMessage, event);
            break;

        default:
            break;
    }

    if (
        nextLiveMessage === state.runtime.liveMessage &&
        nextLiveTools === prevLiveTools &&
        nextActivity === prevActivity &&
        nextNotice === prevNotice
    ) {
        return NO_CHANGE;
    }

    return statePatch({
        runtime: {
            ...state.runtime,
            activityNotice: nextNotice,
            liveActivity: nextActivity,
            liveMessage: nextLiveMessage,
            liveToolExecutions: nextLiveTools,
        },
    });
}

function reduceUiRequest(state: SessionData, request: SessionUiRequest): SessionStreamReduction {
    switch (request.method) {
        case "confirm":
        case "editor":
        case "input":
        case "select": {
            if (state.runtime === null) {
                return NO_CHANGE;
            }
            const nextPending = upsertDialogRequest(state.runtime.pendingUiRequests, request);
            return statePatch({
                runtime: {
                    ...state.runtime,
                    pendingUiRequests: nextPending,
                },
            });
        }

        case "notify": {
            const notice: SessionNotice = {
                id: request.id,
                level: request.notifyType ?? "info",
                message: request.message,
            };
            return statePatch({
                notices: [...state.notices, notice],
            });
        }

        case "set_editor_text":
            return statePatch({
                editorText: {
                    sequence: (state.editorText?.sequence ?? 0) + 1,
                    text: request.text,
                },
            });

        case "setStatus": {
            if (state.runtime === null) {
                return NO_CHANGE;
            }
            return statePatch({
                runtime: updateUiState(state.runtime, (ui) => ({
                    ...ui,
                    statuses: updateStatuses(ui.statuses, request.statusKey, request.statusText),
                })),
            });
        }

        case "setTitle": {
            if (state.runtime === null) {
                return NO_CHANGE;
            }
            const title = request.title.length > 0 ? request.title : null;
            return statePatch({
                runtime: updateUiState(state.runtime, (ui) => ({
                    ...ui,
                    title,
                })),
            });
        }

        case "setWidget": {
            if (state.runtime === null) {
                return NO_CHANGE;
            }
            return statePatch({
                runtime: updateUiState(state.runtime, (ui) => ({
                    ...ui,
                    widgets: updateWidgets(
                        ui.widgets,
                        request.widgetKey,
                        request.widgetLines,
                        request.widgetPlacement ?? "aboveEditor",
                    ),
                })),
            });
        }
    }
}

/** Retry activity of the turn or summarization scope, shown until the retry settles. */
function retryingActivity(
    event: Extract<SessionEvent, { readonly type: "auto_retry_start" | "summarization_retry_scheduled" }>,
    scope: "summarization" | "turn",
): SessionLiveActivity {
    return {
        attempt: event.attempt,
        delayMs: readNonNegativeNumber(event.delayMs) ?? 0,
        errorMessage: event.errorMessage,
        kind: "retrying",
        maxAttempts: event.maxAttempts,
        scope,
    };
}

/** Activity after a turn settles: compaction keeps running, otherwise the session is idle. */
function settledActivity(state: SessionRuntimeSnapshot["state"]): SessionLiveActivity {
    return state.isCompacting ? { kind: "compacting", reason: null } : { kind: "idle" };
}

function snapshotLiveActivity(state: SessionRuntimeSnapshot["state"]): SessionLiveActivity {
    if (state.isCompacting) {
        return { kind: "compacting", reason: null };
    }
    return state.isStreaming ? { kind: "working" } : { kind: "idle" };
}

/** Build a reduction that only patches state; a transcript fetch has its own result shape. */
function statePatch(patch: Partial<SessionData>): SessionStreamReduction {
    return { needsTranscriptFetch: false, patch };
}

function updateStatuses(
    statuses: readonly SessionUiStatus[],
    key: string,
    text: string | undefined,
): SessionUiStatus[] {
    const filtered = statuses.filter((entry) => entry.key !== key);
    if (text === undefined || text.length === 0) {
        return filtered;
    }
    return [...filtered, { key, text }];
}

function updateUiState(
    runtime: SessionRuntimeSnapshot,
    updater: (ui: SessionUiState) => SessionUiState,
): SessionRuntimeSnapshot {
    return {
        ...runtime,
        ui: updater(runtime.ui),
    };
}

function updateWidgets(
    widgets: readonly SessionUiWidget[],
    key: string,
    lines: readonly string[] | undefined,
    placement: SessionUiWidget["placement"],
): SessionUiWidget[] {
    const filtered = widgets.filter((entry) => entry.key !== key);
    if (lines === undefined || lines.length === 0) {
        return filtered;
    }
    return [...filtered, { key, lines: [...lines], placement }];
}

function upsertDialogRequest(
    existing: readonly SessionUiDialogRequest[],
    next: SessionUiDialogRequest,
): readonly SessionUiDialogRequest[] {
    const idx = existing.findIndex((item) => item.id === next.id);
    return idx === -1 ? [...existing, next] : existing.with(idx, next);
}
