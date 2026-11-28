import type { QueueMode, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import type {
    AgentSession,
    ContextUsage,
    ExtensionError,
    FileEntry,
    JsonAgentSessionEvent,
    RpcCommand,
    RpcExtensionUIRequest,
    RpcExtensionUIResponse,
    RpcSessionState,
} from "@earendil-works/pi-coding-agent";

import {
    isFiniteNumber,
    isNonNegativeSafeInteger,
    isRecord,
    isStringArray,
    type JsonDecoder,
    type PatchOf,
    type StrictOmit,
} from "../shared/primitives.ts";
import { WS_CLOSE_CODE } from "../shared/ws.ts";
import {
    createSyncFrameParser,
    type Delivery,
    encodeSyncHandshakeQuery,
    parseDelivery,
    parseSyncHandshakeQuery,
    type SyncCursor,
    type SyncFrame,
    type SyncHandshake,
} from "../sync/index.ts";
import { parseFileEntryArray } from "./http.ts";
import {
    appendSessionPrefixAnchor,
    type EntriesVersion,
    parseEntriesVersion,
    parseSessionId,
    parseSessionPrefixAnchor,
    type SessionId,
    type SessionPrefixAnchor,
} from "./ids.ts";
import { parseSessionModelInfo, type SessionModelInfo } from "./summary.ts";

/** Logical clock cursor for one session stream. */
export type SessionCursor = SyncCursor<"session">;

/** Handshake parameters sent on `/ws/sessions/:id` connect and reconnect. */
export type SessionHandshake = SyncHandshake<"session", SessionPrefixAnchor>;

/** WebSocket close codes used by the session route (standard codes plus session-specific 44xx codes). */
export const SESSION_CLOSE_CODE = {
    ...WS_CLOSE_CODE,
    sessionClosed: 4400,
    sessionNotFound: 4404,
} as const;

/** One known close code used by the session WebSocket route. */
export type SessionCloseCode = (typeof SESSION_CLOSE_CODE)[keyof typeof SESSION_CLOSE_CODE];

/** Why a browser client closed a session socket. */
export type SessionCloseReason = "client" | SessionRemoteCloseReason;

/** HTTP offload metadata for session entry slices (`baseEntryCount` lives on the enclosing payload). */
export interface SessionEntriesHttpMeta {
    readonly entryCount: number;
}

/** Versioned entry slice carried by session snapshots and `entries_appended` deltas. */
export interface SessionEntrySlice {
    readonly baseEntryCount: number;
    readonly entries: Delivery<readonly FileEntry[], SessionEntriesHttpMeta>;
    readonly entriesVersion: EntriesVersion;
}

/** Command outcome for `steer` and `follow_up`, derived from the SDK session methods. */
export type SessionQueuedInputDisposition = Awaited<ReturnType<AgentSession["steer"]>>;

/** Why the server closed a session socket. */
export type SessionRemoteCloseReason = "disconnected" | "session" | "slow-consumer";

/**
 * State snapshot of one open session runtime, derived from the SDK {@link RpcSessionState}.
 *
 * The snapshot deliberately omits `sessionFile` so clients never learn host filesystem locations,
 * and omits `pendingMessageCount` because `steeringMessages` and `followUpMessages` already carry
 * the exact queue contents. `name` is `null` when the session has no display name.
 */
/** Physical model and thinking level of the latest response under a virtual model selection. */
export interface SessionRoutedModel {
    readonly model: SessionModelInfo;
    readonly thinkingLevel?: ThinkingLevel | undefined;
}

export interface SessionStateSnapshot extends Readonly<
    StrictOmit<RpcSessionState, "model" | "pendingMessageCount" | "sessionFile" | "sessionId" | "sessionName">
> {
    /** Estimated context tokens and percentage, or `null` when the SDK has no estimate yet. */
    readonly contextUsage: ContextUsage | null;
    readonly cwd: string;
    readonly followUpMessages: readonly string[];
    readonly model: null | SessionModelInfo;
    readonly name: null | string;
    /** Physical model behind the latest virtual-model response, or `null` for a direct selection. */
    readonly routedModel: null | SessionRoutedModel;
    readonly sessionId: SessionId;
    readonly steeringMessages: readonly string[];
}

/** Extension-owned chrome that stays with the session across reconnects. */
export interface SessionUiState {
    readonly statuses: readonly SessionUiStatus[];
    /** Window title set through `ctx.ui.setTitle`, or `null` when the extension set none. */
    readonly title: null | string;
    readonly widgets: readonly SessionUiWidget[];
}

/** Full or prefix-anchored session snapshot replicated over the Sync lane. */
/** One extension status line set through `ctx.ui.setStatus`. */
export interface SessionUiStatus {
    readonly key: string;
    readonly text: string;
}

/** One extension widget set through `ctx.ui.setWidget`; lines render verbatim. */
export interface SessionUiWidget {
    readonly key: string;
    readonly lines: readonly string[];
    readonly placement: "aboveEditor" | "belowEditor";
}

/**
 * Classifies a server-sent close code.
 *
 * A deliberate session close and a missing session are terminal. A slow consumer is closed so
 * the client can reconnect and replay. Everything else, including the standard `goingAway` code,
 * is treated as a transport drop that can be retried.
 */
export function classifySessionClose(code: number): SessionRemoteCloseReason {
    switch (code) {
        case SESSION_CLOSE_CODE.sessionClosed:
        case SESSION_CLOSE_CODE.sessionNotFound:
            return "session";
        case SESSION_CLOSE_CODE.slowConsumer:
            return "slow-consumer";
        default:
            return "disconnected";
    }
}

/** Empty chrome for a session whose extensions set nothing yet. */
export const EMPTY_SESSION_UI_STATE: SessionUiState = {
    statuses: [],
    title: null,
    widgets: [],
};

/** Causal session state mutations replicated on the unified session sync clock. */
export type SessionDelta =
    | { readonly event: JsonAgentSessionEvent; readonly kind: "agent_event" }
    | ({ readonly kind: "entries_appended" } & SessionEntrySlice)
    | ({ readonly kind: "extension_error" } & Readonly<StrictOmit<ExtensionError, "stack">>)
    | { readonly kind: "state_patched"; readonly patch: SessionStatePatch }
    | { readonly kind: "ui_request"; readonly request: RpcExtensionUIRequest }
    | { readonly kind: "ui_resolved"; readonly requestId: string };

/**
 * Control command payload sent inside `rpc:command`.
 *
 * Every command may carry an `id`; the matching `rpc:response` repeats it so clients can correlate
 * concurrent commands.
 */
export type SessionRpcCommand = Extract<
    RpcCommand,
    {
        type:
            | "abort"
            | "clear_queue"
            | "compact"
            | "follow_up"
            | "get_available_models"
            | "get_available_thinking_levels"
            | "get_state"
            | "prompt"
            | "set_model"
            | "set_session_name"
            | "set_thinking_level"
            | "steer";
    }
>;

/** Orthogonal server-to-client RPC lane responses and protocol errors. */
export type SessionRpcServerMessage =
    | {
          readonly code?: string | undefined;
          /** Present when the rejected input carried a command or request id. */
          readonly id?: string | undefined;
          readonly message: string;
          readonly type: "rpc:error";
      }
    | {
          readonly command: SessionWsCommandName;
          readonly data?: unknown;
          readonly id?: string | undefined;
          readonly success: true;
          readonly type: "rpc:response";
      }
    | {
          readonly command: SessionWsCommandName;
          readonly error: string;
          readonly id?: string | undefined;
          readonly success: false;
          readonly type: "rpc:response";
      };

/** Full or prefix-anchored session snapshot replicated over the Sync lane. */
export interface SessionSnapshot extends SessionEntrySlice {
    readonly liveMessage: AssistantMessage | null;
    /** Dialog requests that are still waiting for a response. */
    readonly pendingUiRequests: readonly ExtensionDialogRequest[];
    readonly state: SessionStateSnapshot;
    /** Extension chrome needed by late clients; the same changes also arrive as `ui_request` deltas. */
    readonly uiState: SessionUiState;
}

/**
 * Incremental patch for {@link SessionStateSnapshot} fields mutated outside `AgentSessionEvent`
 * (such as `set_model` or message count updates).
 */
export type SessionStatePatch = PatchOf<
    SessionStateSnapshot,
    | "autoCompactionEnabled"
    | "contextUsage"
    | "followUpMode"
    | "messageCount"
    | "model"
    | "routedModel"
    | "steeringMode"
>;

/** Server-to-client Sync lane frames for `/ws/sessions/:id`. */
export type SessionSyncFrame = SyncFrame<"session", SessionSnapshot, SessionDelta>;

/** Orthogonal client-to-server RPC lane messages sent over `/ws/sessions/:id`. */
export type SessionWsClientMessage =
    | { readonly command: SessionRpcCommand; readonly type: "rpc:command" }
    | { readonly response: RpcExtensionUIResponse; readonly type: "rpc:ui_response" };

/** Discriminant names of client control commands that produce a {@link SessionRpcServerMessage}. */
export type SessionWsCommandName = SessionRpcCommand["type"];

/** Messages the server sends over `/ws/sessions/:id` (Sync lane + orthogonal RPC lane). */
export type SessionWsServerMessage = SessionRpcServerMessage | SessionSyncFrame;

const THINKING_LEVELS: Readonly<Record<ThinkingLevel, true>> = {
    high: true,
    low: true,
    max: true,
    medium: true,
    minimal: true,
    off: true,
    xhigh: true,
};

const QUEUE_MODES: Readonly<Record<QueueMode, true>> = {
    all: true,
    "one-at-a-time": true,
};

const SESSION_WS_COMMAND_NAMES: Readonly<Record<SessionWsCommandName, true>> = {
    abort: true,
    clear_queue: true,
    compact: true,
    follow_up: true,
    get_available_models: true,
    get_available_thinking_levels: true,
    get_state: true,
    prompt: true,
    set_model: true,
    set_session_name: true,
    set_thinking_level: true,
    steer: true,
};

/** Read a command or UI request id from unvalidated input so protocol errors can still be correlated. */
export function commandIdOf(value: unknown): string | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    if (value.type === "rpc:command" && isRecord(value.command) && typeof value.command.id === "string") {
        return value.command.id;
    }
    if (value.type === "rpc:ui_response" && isRecord(value.response) && typeof value.response.id === "string") {
        return value.response.id;
    }
    return typeof value.id === "string" ? value.id : undefined;
}

/** Encode `/ws/sessions/:id` handshake parameters symmetric with {@link parseSessionWsHandshakeQuery}. */
export function encodeSessionWsHandshakeQuery(handshake?: SessionHandshake): URLSearchParams {
    return encodeSyncHandshakeQuery(handshake, appendSessionPrefixAnchor);
}

/** Returns true when `value` is a base64 image block matching the SDK {@link ImageContent} shape. */
export function isImageContent(value: unknown): value is ImageContent {
    return (
        isRecord(value) &&
        value.type === "image" &&
        typeof value.data === "string" &&
        typeof value.mimeType === "string"
    );
}

/** Returns true when `value` is one of the known SDK {@link ThinkingLevel} literals. */
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
    return typeof value === "string" && Object.hasOwn(THINKING_LEVELS, value);
}

/** Parse one `extension_ui_response` payload, or return `null` when the shape is invalid. */
export function parseExtensionUiResponse(value: unknown): null | RpcExtensionUIResponse {
    if (!isRecord(value) || value.type !== "extension_ui_response" || typeof value.id !== "string") {
        return null;
    }
    if (value.cancelled === true) {
        return { cancelled: true, id: value.id, type: "extension_ui_response" };
    }
    if (typeof value.confirmed === "boolean") {
        return { confirmed: value.confirmed, id: value.id, type: "extension_ui_response" };
    }
    if (typeof value.value === "string") {
        return { id: value.id, type: "extension_ui_response", value: value.value };
    }
    return null;
}

/** Parse one control command payload for `rpc:command`, or return `null` when invalid. */
export function parseSessionRpcCommand(value: unknown): null | SessionRpcCommand {
    if (!isRecord(value) || typeof value.type !== "string") {
        return null;
    }
    if (value.id !== undefined && typeof value.id !== "string") {
        return null;
    }
    const id = withId(value);

    switch (value.type) {
        case "abort":
            return { type: "abort", ...id };
        case "clear_queue":
            return { type: "clear_queue", ...id };
        case "compact": {
            if (value.customInstructions !== undefined && typeof value.customInstructions !== "string") {
                return null;
            }
            return {
                type: "compact",
                ...id,
                ...(value.customInstructions === undefined ? {} : { customInstructions: value.customInstructions }),
            };
        }
        case "follow_up":
        case "steer": {
            if (typeof value.message !== "string" || (value.images !== undefined && !isValidImages(value.images))) {
                return null;
            }
            const base = {
                ...id,
                message: value.message,
                ...(value.images === undefined ? {} : { images: value.images }),
            };
            return value.type === "steer" ? { type: "steer", ...base } : { type: "follow_up", ...base };
        }
        case "get_available_models":
            return { type: "get_available_models", ...id };
        case "get_available_thinking_levels":
            return { type: "get_available_thinking_levels", ...id };
        case "get_state":
            return { type: "get_state", ...id };
        case "prompt": {
            if (typeof value.message !== "string" || (value.images !== undefined && !isValidImages(value.images))) {
                return null;
            }
            if (
                value.streamingBehavior !== undefined &&
                value.streamingBehavior !== "steer" &&
                value.streamingBehavior !== "followUp"
            ) {
                return null;
            }
            return {
                type: "prompt",
                ...id,
                message: value.message,
                ...(value.images === undefined ? {} : { images: value.images }),
                ...(value.streamingBehavior === undefined ? {} : { streamingBehavior: value.streamingBehavior }),
            };
        }
        case "set_model": {
            if (typeof value.provider !== "string" || typeof value.modelId !== "string") {
                return null;
            }
            return { type: "set_model", ...id, modelId: value.modelId, provider: value.provider };
        }
        case "set_session_name": {
            if (typeof value.name !== "string") {
                return null;
            }
            return { type: "set_session_name", ...id, name: value.name };
        }
        case "set_thinking_level": {
            if (!isThinkingLevel(value.level)) {
                return null;
            }
            return { type: "set_thinking_level", ...id, level: value.level };
        }
        default:
            return null;
    }
}

/**
 * Validate and normalize one client RPC frame (`rpc:command` or `rpc:ui_response`) from parsed JSON.
 *
 * Returns `null` for unknown types, missing fields, and invalid payloads.
 */
export function parseSessionWsClientMessage(value: unknown): null | SessionWsClientMessage {
    if (!isRecord(value) || typeof value.type !== "string") {
        return null;
    }
    if (value.type === "rpc:command") {
        const command = parseSessionRpcCommand(value.command);
        return command === null ? null : { command, type: "rpc:command" };
    }
    if (value.type === "rpc:ui_response") {
        const response = parseExtensionUiResponse(value.response);
        return response === null ? null : { response, type: "rpc:ui_response" };
    }
    return null;
}

/**
 * Parse `/ws/sessions/:id` handshake query parameters (`epoch`, `afterSeq`, and optional
 * `SessionPrefixAnchor`). Missing or malformed fields degrade cleanly so the server falls back to
 * a full snapshot.
 */
export function parseSessionWsHandshakeQuery(query: unknown): SessionHandshake {
    return parseSyncHandshakeQuery<"session", SessionPrefixAnchor>(query, parseSessionPrefixAnchor);
}

function isAssistantMessage(raw: unknown): raw is AssistantMessage {
    return isRecord(raw) && raw.role === "assistant" && Array.isArray(raw.content);
}

function isJsonAgentSessionEvent(raw: unknown): raw is JsonAgentSessionEvent {
    return isRecord(raw) && typeof raw.type === "string";
}

function isQueueMode(value: unknown): value is QueueMode {
    return typeof value === "string" && Object.hasOwn(QUEUE_MODES, value);
}

function isSessionWsCommandName(value: unknown): value is SessionWsCommandName {
    return typeof value === "string" && Object.hasOwn(SESSION_WS_COMMAND_NAMES, value);
}

function isValidImages(value: unknown): value is ImageContent[] {
    return Array.isArray(value) && value.every(isImageContent);
}

function withId(fields: Record<string, unknown>): { readonly id?: string } {
    return typeof fields.id === "string" ? { id: fields.id } : {};
}

const NOTIFY_TYPES: Readonly<Record<"error" | "info" | "warning", true>> = {
    error: true,
    info: true,
    warning: true,
};

/**
 * Extension UI request that blocks its extension until a client answers.
 *
 * Derived from the SDK union so the dialog fields stay in step with the installed SDK. The wire
 * parser accepts every request method because the sync lane also carries notifications and status
 * updates; a dialog renders only these four.
 */
export type ExtensionDialogRequest = Extract<
    RpcExtensionUIRequest,
    { readonly method: "confirm" | "editor" | "input" | "select" }
>;

/** Decoded extension chrome command from the UI lane. */
export type SessionUiChromeRequest =
    | { readonly key: string; readonly kind: "status"; readonly text: string | undefined }
    | {
          readonly key: string;
          readonly kind: "widget";
          readonly lines: readonly string[] | undefined;
          readonly placement: "aboveEditor" | "belowEditor";
      }
    | { readonly kind: "title"; readonly title: string };

/** Editor text command carried by the sync lane; it replaces the composer draft. */
export interface SetEditorTextRequest {
    readonly text: string;
}

/** Decode one dialog request from an untrusted sync payload, or return `null` when malformed. */
export function parseExtensionDialogRequest(raw: unknown): ExtensionDialogRequest | null {
    if (!isRecord(raw) || raw.type !== "extension_ui_request" || typeof raw.id !== "string") {
        return null;
    }
    const timeout = raw.timeout;
    if (timeout !== undefined && (!isFiniteNumber(timeout) || timeout < 0)) {
        return null;
    }
    const withTimeout = timeout === undefined ? {} : { timeout };
    switch (raw.method) {
        case "confirm": {
            if (typeof raw.title !== "string" || typeof raw.message !== "string") {
                return null;
            }
            return {
                id: raw.id,
                message: raw.message,
                method: "confirm",
                title: raw.title,
                type: "extension_ui_request",
                ...withTimeout,
            };
        }
        case "editor": {
            if (typeof raw.title !== "string" || (raw.prefill !== undefined && typeof raw.prefill !== "string")) {
                return null;
            }
            // The SDK editor dialog has no timeout field, so an extra one is dropped instead of forwarded.
            return {
                id: raw.id,
                method: "editor",
                title: raw.title,
                type: "extension_ui_request",
                ...(raw.prefill === undefined ? {} : { prefill: raw.prefill }),
            };
        }
        case "input": {
            if (
                typeof raw.title !== "string" ||
                (raw.placeholder !== undefined && typeof raw.placeholder !== "string")
            ) {
                return null;
            }
            return {
                id: raw.id,
                method: "input",
                title: raw.title,
                type: "extension_ui_request",
                ...(raw.placeholder === undefined ? {} : { placeholder: raw.placeholder }),
                ...withTimeout,
            };
        }
        case "select": {
            if (typeof raw.title !== "string" || !isStringArray(raw.options)) {
                return null;
            }
            return {
                id: raw.id,
                method: "select",
                options: raw.options,
                title: raw.title,
                type: "extension_ui_request",
                ...withTimeout,
            };
        }
        default:
            return null;
    }
}

/** Parse one {@link RpcExtensionUIRequest} from untrusted JSON, or return `null` when malformed. */
export function parseRpcExtensionUiRequest(raw: unknown): null | RpcExtensionUIRequest {
    if (!isRecord(raw) || raw.type !== "extension_ui_request" || typeof raw.id !== "string") {
        return null;
    }
    switch (raw.method) {
        case "confirm":
        case "editor":
        case "input":
        case "select":
            return parseExtensionDialogRequest(raw);
        case "notify": {
            if (typeof raw.message !== "string" || (raw.notifyType !== undefined && !isNotifyType(raw.notifyType))) {
                return null;
            }
            return {
                id: raw.id,
                message: raw.message,
                method: "notify",
                type: "extension_ui_request",
                ...(raw.notifyType === undefined ? {} : { notifyType: raw.notifyType }),
            };
        }
        case "set_editor_text": {
            if (typeof raw.text !== "string") {
                return null;
            }
            return {
                id: raw.id,
                method: "set_editor_text",
                text: raw.text,
                type: "extension_ui_request",
            };
        }
        case "setStatus": {
            if (
                typeof raw.statusKey !== "string" ||
                (raw.statusText !== undefined && typeof raw.statusText !== "string")
            ) {
                return null;
            }
            return {
                id: raw.id,
                method: "setStatus",
                statusKey: raw.statusKey,
                statusText: raw.statusText,
                type: "extension_ui_request",
            };
        }
        case "setTitle": {
            if (typeof raw.title !== "string") {
                return null;
            }
            return {
                id: raw.id,
                method: "setTitle",
                title: raw.title,
                type: "extension_ui_request",
            };
        }
        case "setWidget": {
            if (
                typeof raw.widgetKey !== "string" ||
                (raw.widgetLines !== undefined && !isStringArray(raw.widgetLines))
            ) {
                return null;
            }
            const placement = parseOptionalWidgetPlacement(raw.widgetPlacement);
            if (placement === null) {
                return null;
            }
            return {
                id: raw.id,
                method: "setWidget",
                type: "extension_ui_request",
                widgetKey: raw.widgetKey,
                widgetLines: raw.widgetLines,
                ...(placement === undefined ? {} : { widgetPlacement: placement }),
            };
        }
        default:
            return null;
    }
}

/** Parse one {@link SessionDelta} payload, or return `null` when malformed. */
export function parseSessionDelta(raw: unknown): null | SessionDelta {
    if (!isRecord(raw) || typeof raw.kind !== "string") {
        return null;
    }
    switch (raw.kind) {
        case "agent_event":
            return isJsonAgentSessionEvent(raw.event) ? { event: raw.event, kind: "agent_event" } : null;
        case "entries_appended": {
            const slice = parseSessionEntrySlice(raw);
            return slice === null ? null : { kind: "entries_appended", ...slice };
        }
        case "extension_error":
            if (
                typeof raw.extensionPath !== "string" ||
                typeof raw.event !== "string" ||
                typeof raw.error !== "string"
            ) {
                return null;
            }
            return {
                error: raw.error,
                event: raw.event,
                extensionPath: raw.extensionPath,
                kind: "extension_error",
            };
        case "state_patched": {
            const patch = parseSessionStatePatch(raw.patch);
            return patch === null ? null : { kind: "state_patched", patch };
        }
        case "ui_request": {
            const request = parseRpcExtensionUiRequest(raw.request);
            return request === null ? null : { kind: "ui_request", request };
        }
        case "ui_resolved":
            return typeof raw.requestId === "string" && raw.requestId.length > 0
                ? { kind: "ui_resolved", requestId: raw.requestId }
                : null;
        default:
            return null;
    }
}

/** Parse one {@link SessionSnapshot} payload, or return `null` when malformed. */
export function parseSessionSnapshot(raw: unknown): null | SessionSnapshot {
    if (!isRecord(raw)) {
        return null;
    }
    const slice = parseSessionEntrySlice(raw);
    const state = parseSessionStateSnapshot(raw.state);
    const liveMessage = parseLiveMessage(raw.liveMessage);
    const pendingUiRequests = parsePendingUiRequests(raw.pendingUiRequests);
    const uiState = parseSessionUiState(raw.uiState);
    if (
        slice === null ||
        state === null ||
        liveMessage === undefined ||
        pendingUiRequests === null ||
        uiState === null
    ) {
        return null;
    }
    return {
        ...slice,
        liveMessage,
        pendingUiRequests,
        state,
        uiState,
    };
}

/** Parse one {@link SessionStatePatch} payload, or return `null` when malformed or empty. */
export function parseSessionStatePatch(raw: unknown): null | SessionStatePatch {
    if (!isRecord(raw)) {
        return null;
    }
    let hasField = false;
    let model: null | SessionModelInfo | undefined;
    if (raw.model !== undefined) {
        const parsed = parseNullableModelInfo(raw.model);
        if (parsed === undefined) {
            return null;
        }
        model = parsed;
        hasField = true;
    }
    let contextUsage: ContextUsage | null | undefined;
    if (raw.contextUsage !== undefined) {
        const parsed = parseContextUsage(raw.contextUsage);
        if (parsed === undefined) {
            return null;
        }
        contextUsage = parsed;
        hasField = true;
    }
    let routedModel: null | SessionRoutedModel | undefined;
    if (raw.routedModel !== undefined) {
        const parsed = parseSessionRoutedModel(raw.routedModel);
        if (parsed === undefined) {
            return null;
        }
        routedModel = parsed;
        hasField = true;
    }
    let messageCount: number | undefined;
    if (raw.messageCount !== undefined) {
        if (!isNonNegativeSafeInteger(raw.messageCount)) {
            return null;
        }
        messageCount = raw.messageCount;
        hasField = true;
    }
    let autoCompactionEnabled: boolean | undefined;
    if (raw.autoCompactionEnabled !== undefined) {
        if (typeof raw.autoCompactionEnabled !== "boolean") {
            return null;
        }
        autoCompactionEnabled = raw.autoCompactionEnabled;
        hasField = true;
    }
    let steeringMode: QueueMode | undefined;
    if (raw.steeringMode !== undefined) {
        if (!isQueueMode(raw.steeringMode)) {
            return null;
        }
        steeringMode = raw.steeringMode;
        hasField = true;
    }
    let followUpMode: QueueMode | undefined;
    if (raw.followUpMode !== undefined) {
        if (!isQueueMode(raw.followUpMode)) {
            return null;
        }
        followUpMode = raw.followUpMode;
        hasField = true;
    }
    if (!hasField) {
        return null;
    }
    return {
        ...(model === undefined ? {} : { model }),
        ...(contextUsage === undefined ? {} : { contextUsage }),
        ...(routedModel === undefined ? {} : { routedModel }),
        ...(messageCount === undefined ? {} : { messageCount }),
        ...(autoCompactionEnabled === undefined ? {} : { autoCompactionEnabled }),
        ...(steeringMode === undefined ? {} : { steeringMode }),
        ...(followUpMode === undefined ? {} : { followUpMode }),
    };
}

/** Parse one {@link SessionStateSnapshot} payload, or return `null` when malformed. */
export function parseSessionStateSnapshot(raw: unknown): null | SessionStateSnapshot {
    if (!isRecord(raw)) {
        return null;
    }
    const sessionId = parseSessionId(raw.sessionId);
    if (sessionId === null || typeof raw.cwd !== "string" || (raw.name !== null && typeof raw.name !== "string")) {
        return null;
    }
    const model = parseNullableModelInfo(raw.model);
    const contextUsage = parseContextUsage(raw.contextUsage);
    const routedModel = parseSessionRoutedModel(raw.routedModel);
    if (
        model === undefined ||
        contextUsage === undefined ||
        routedModel === undefined ||
        !isThinkingLevel(raw.thinkingLevel) ||
        typeof raw.isStreaming !== "boolean" ||
        typeof raw.isCompacting !== "boolean" ||
        !isQueueMode(raw.steeringMode) ||
        !isQueueMode(raw.followUpMode) ||
        typeof raw.autoCompactionEnabled !== "boolean" ||
        !isNonNegativeSafeInteger(raw.messageCount) ||
        !isStringArray(raw.steeringMessages) ||
        !isStringArray(raw.followUpMessages)
    ) {
        return null;
    }
    return {
        autoCompactionEnabled: raw.autoCompactionEnabled,
        contextUsage,
        cwd: raw.cwd,
        followUpMessages: raw.followUpMessages,
        followUpMode: raw.followUpMode,
        isCompacting: raw.isCompacting,
        isStreaming: raw.isStreaming,
        messageCount: raw.messageCount,
        model,
        name: raw.name,
        routedModel,
        sessionId,
        steeringMessages: raw.steeringMessages,
        steeringMode: raw.steeringMode,
        thinkingLevel: raw.thinkingLevel,
    };
}

/** Decode one `setStatus`, `setWidget`, or `setTitle` request, or return `null`. */
export function parseSessionUiChromeRequest(raw: unknown): null | SessionUiChromeRequest {
    if (!isRecord(raw) || raw.type !== "extension_ui_request" || typeof raw.id !== "string") {
        return null;
    }
    switch (raw.method) {
        case "setStatus":
            if (
                typeof raw.statusKey !== "string" ||
                (raw.statusText !== undefined && typeof raw.statusText !== "string")
            ) {
                return null;
            }
            return { key: raw.statusKey, kind: "status", text: raw.statusText };
        case "setTitle":
            if (typeof raw.title !== "string") {
                return null;
            }
            return { kind: "title", title: raw.title };
        case "setWidget": {
            if (
                typeof raw.widgetKey !== "string" ||
                (raw.widgetLines !== undefined && !isStringArray(raw.widgetLines))
            ) {
                return null;
            }
            const placement = parseOptionalWidgetPlacement(raw.widgetPlacement);
            if (placement === null) {
                return null;
            }
            return {
                key: raw.widgetKey,
                kind: "widget",
                lines: raw.widgetLines,
                placement: placement ?? "aboveEditor",
            };
        }
        default:
            return null;
    }
}

/** Parse one {@link SessionUiState} payload, or return `null` when malformed. */
export function parseSessionUiState(raw: unknown): null | SessionUiState {
    if (!isRecord(raw) || !Array.isArray(raw.statuses) || !Array.isArray(raw.widgets)) {
        return null;
    }
    if (raw.title !== null && typeof raw.title !== "string") {
        return null;
    }
    const statuses: SessionUiStatus[] = [];
    for (const item of raw.statuses) {
        const status = parseSessionUiStatus(item);
        if (status === null) {
            return null;
        }
        statuses.push(status);
    }
    const widgets: SessionUiWidget[] = [];
    for (const item of raw.widgets) {
        const widget = parseSessionUiWidget(item);
        if (widget === null) {
            return null;
        }
        widgets.push(widget);
    }
    return { statuses, title: raw.title, widgets };
}

/** Decode one `set_editor_text` command, or return `null` when the shape is invalid. */
export function parseSetEditorTextRequest(raw: unknown): null | SetEditorTextRequest {
    if (
        !isRecord(raw) ||
        raw.type !== "extension_ui_request" ||
        typeof raw.id !== "string" ||
        raw.method !== "set_editor_text" ||
        typeof raw.text !== "string"
    ) {
        return null;
    }
    return { text: raw.text };
}

function isNotifyType(value: unknown): value is "error" | "info" | "warning" {
    return typeof value === "string" && Object.hasOwn(NOTIFY_TYPES, value);
}

function isNullableNonNegativeFinite(raw: unknown): raw is null | number {
    return raw === null || (isFiniteNumber(raw) && raw >= 0);
}

function parseContextUsage(raw: unknown): ContextUsage | null | undefined {
    if (raw === null) {
        return null;
    }
    if (
        !isRecord(raw) ||
        !isNullableNonNegativeFinite(raw.tokens) ||
        !isFiniteNumber(raw.contextWindow) ||
        raw.contextWindow < 0 ||
        !isNullableNonNegativeFinite(raw.percent)
    ) {
        return undefined;
    }
    return { contextWindow: raw.contextWindow, percent: raw.percent, tokens: raw.tokens };
}

function parseLiveMessage(raw: unknown): AssistantMessage | null | undefined {
    if (raw === null) {
        return null;
    }
    return isAssistantMessage(raw) ? raw : undefined;
}

function parseNullableModelInfo(raw: unknown): null | SessionModelInfo | undefined {
    if (raw === null) {
        return null;
    }
    const parsed = parseSessionModelInfo(raw);
    return parsed === null ? undefined : parsed;
}

function parseOptionalWidgetPlacement(raw: unknown): "aboveEditor" | "belowEditor" | null | undefined {
    if (raw === undefined) {
        return undefined;
    }
    if (raw === "aboveEditor" || raw === "belowEditor") {
        return raw;
    }
    return null;
}

function parsePendingUiRequests(raw: unknown): ExtensionDialogRequest[] | null {
    if (!Array.isArray(raw)) {
        return null;
    }
    const requests: ExtensionDialogRequest[] = [];
    for (const item of raw) {
        const dialog = parseExtensionDialogRequest(item);
        if (dialog === null) {
            return null;
        }
        requests.push(dialog);
    }
    return requests;
}

function parseRpcErrorMessage(raw: Record<string, unknown>): null | SessionRpcServerMessage {
    if (
        typeof raw.message !== "string" ||
        (raw.code !== undefined && typeof raw.code !== "string") ||
        (raw.id !== undefined && typeof raw.id !== "string")
    ) {
        return null;
    }
    return {
        type: "rpc:error",
        ...(typeof raw.code === "string" ? { code: raw.code } : {}),
        message: raw.message,
        ...(typeof raw.id === "string" ? { id: raw.id } : {}),
    };
}

function parseRpcResponseMessage(raw: Record<string, unknown>): null | SessionRpcServerMessage {
    if (raw.id !== undefined && typeof raw.id !== "string") {
        return null;
    }
    if (!isSessionWsCommandName(raw.command)) {
        return null;
    }
    const idField = typeof raw.id === "string" ? { id: raw.id } : {};
    if (raw.success === true) {
        return {
            type: "rpc:response",
            ...idField,
            command: raw.command,
            success: true,
            ...(raw.data === undefined ? {} : { data: raw.data }),
        };
    }
    if (raw.success === false && typeof raw.error === "string") {
        return {
            type: "rpc:response",
            ...idField,
            command: raw.command,
            error: raw.error,
            success: false,
        };
    }
    return null;
}

function parseSessionEntriesHttpMeta(raw: unknown): null | SessionEntriesHttpMeta {
    if (!isRecord(raw) || !isNonNegativeSafeInteger(raw.entryCount)) {
        return null;
    }
    return { entryCount: raw.entryCount };
}

function parseSessionEntrySlice(raw: Record<string, unknown>): null | SessionEntrySlice {
    const entriesVersion = parseEntriesVersion(raw.entriesVersion);
    const entries = parseDelivery(raw.entries, parseFileEntryArray, parseSessionEntriesHttpMeta);
    if (entriesVersion === null || !isNonNegativeSafeInteger(raw.baseEntryCount) || entries === null) {
        return null;
    }
    return {
        baseEntryCount: raw.baseEntryCount,
        entries,
        entriesVersion,
    };
}

function parseSessionRoutedModel(raw: unknown): null | SessionRoutedModel | undefined {
    if (raw === null) {
        return null;
    }
    if (!isRecord(raw)) {
        return undefined;
    }
    const model = parseSessionModelInfo(raw.model);
    if (model === null || (raw.thinkingLevel !== undefined && !isThinkingLevel(raw.thinkingLevel))) {
        return undefined;
    }
    return { model, ...(raw.thinkingLevel === undefined ? {} : { thinkingLevel: raw.thinkingLevel }) };
}

function parseSessionUiStatus(raw: unknown): null | SessionUiStatus {
    if (!isRecord(raw) || typeof raw.key !== "string" || typeof raw.text !== "string") {
        return null;
    }
    return { key: raw.key, text: raw.text };
}

function parseSessionUiWidget(raw: unknown): null | SessionUiWidget {
    if (!isRecord(raw) || typeof raw.key !== "string" || !isStringArray(raw.lines)) {
        return null;
    }
    const placement = parseOptionalWidgetPlacement(raw.placement);
    if (placement === null) {
        return null;
    }
    return {
        key: raw.key,
        lines: raw.lines,
        placement: placement ?? "aboveEditor",
    };
}

/** Decoder for {@link SessionSyncFrame} envelopes on the `/ws/sessions/:id` Sync lane. */
export const parseSessionSyncFrame: JsonDecoder<SessionSyncFrame> = createSyncFrameParser<
    "session",
    SessionSnapshot,
    SessionDelta
>({
    parseDelta: parseSessionDelta,
    parseSnapshot: parseSessionSnapshot,
});

/**
 * Parse one server-sent `/ws/sessions/:id` WebSocket message from untrusted JSON, or return `null`
 * when malformed or unknown.
 */
export function parseSessionWsServerMessage(raw: unknown): null | SessionWsServerMessage {
    if (!isRecord(raw) || typeof raw.type !== "string") {
        return null;
    }
    if (raw.type.startsWith("sync:")) {
        return parseSessionSyncFrame(raw);
    }
    switch (raw.type) {
        case "rpc:error":
            return parseRpcErrorMessage(raw);
        case "rpc:response":
            return parseRpcResponseMessage(raw);
        default:
            return null;
    }
}
