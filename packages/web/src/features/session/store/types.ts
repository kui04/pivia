import type {
    HostId,
    SessionCommand,
    SessionConfig,
    SessionEntriesVersion,
    SessionEntryId,
    SessionEvent,
    SessionExtensionError,
    SessionId,
    SessionSnapshot,
    SessionState,
    SessionStreamMessage,
    SessionUiDialogRequest,
    SessionUiResponse,
    SessionUiState,
} from "@pivia/protocol";

import type { PiviaClient, WsResponseByRequestType } from "@/core/api";
import type { CachedSessionEntry, SessionCache } from "@/core/cache";

import type { LiveToolExecutionState } from "./tool-details";

/** Compaction trigger reason carried by `compaction_start`, or `null` from a snapshot state flag. */
export type CompactionReason = Extract<SessionEvent, { readonly type: "compaction_start" }>["reason"] | null;

/** Imperative actions exposed by one per-session store. */
export interface SessionActions {
    /** Mark the editor text handoff as consumed by the composer. */
    readonly acknowledgeEditorText: (sequence: number) => void;
    /** Hydrate from IndexedDB and attach the session over `/ws`. */
    readonly attach: (hostId: HostId) => Promise<void>;
    /** Apply an initial server snapshot already attached by `session:create` without re-attaching over `/ws`. */
    readonly attachSnapshot: (hostId: HostId, snapshot: SessionSnapshot) => void;
    /** Detach the session over `/ws` and cancel in-flight transcript fetches. */
    readonly detach: () => Promise<void>;
    /** Remove notices after the UI reported them through the toast stack. */
    readonly dismissNotices: (ids: readonly string[]) => void;
    /** Apply one multiplexed `session:*` push message routed by {@link SessionPool}. */
    readonly handleStreamMessage: (message: SessionStreamMessage) => void;
    /** Retry a failed HTTP transcript fetch (`sync.kind === "error"`). */
    readonly retryTranscriptFetch: () => Promise<void>;
    readonly sendCommand: (command: SessionCommand) => Promise<WsResponseByRequestType["session:command"]>;
    readonly sendUiResponse: (response: SessionUiResponse) => Promise<WsResponseByRequestType["session:ui-response"]>;
    /** Queue text into the session composer once attached (for example after branching before a turn). */
    readonly setEditorText: (text: string) => void;
}

/** Transient terminal compaction or auto-retry status notice shown until the next run starts. */
export interface SessionActivityNotice {
    readonly message: string;
    readonly tone: "error" | "status";
}

/** Attachment lifecycle of one pooled session store. */
export type SessionAttachmentState =
    | { readonly kind: "attached" }
    | { readonly kind: "attaching" }
    | { readonly kind: "closed"; readonly message: string }
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "hydrating" };

/** Narrow API surface consumed by session stores and {@link SessionPool}. */
export type SessionClient = Pick<
    PiviaClient,
    "attachSession" | "detachSession" | "getTranscript" | "sendSessionCommand" | "sendSessionUiResponse"
>;

/** Reactive state data owned by one per-session vanilla store (named to avoid colliding with protocol `SessionState`). */
export interface SessionData {
    readonly attachment: SessionAttachmentState;
    readonly editorText: null | SessionEditorTextCommand;
    readonly extensionError: null | SessionExtensionError;
    readonly notices: readonly SessionNotice[];
    readonly runtime: null | SessionRuntimeSnapshot;
    readonly sessionId: SessionId;
    readonly transcript: SessionTranscriptState;
}

/** One-shot editor text command pushed by an extension (`set_editor_text`). */
export interface SessionEditorTextCommand {
    readonly sequence: number;
    readonly text: string;
}

/** Live session activity driving `WorkingIndicator` and compaction/retry banners. */
export type SessionLiveActivity =
    | {
          readonly attempt: number;
          readonly delayMs: number;
          readonly errorMessage: string;
          readonly kind: "retrying";
          readonly maxAttempts: number;
          readonly scope: "summarization" | "turn";
      }
    | { readonly kind: "compacting"; readonly reason: CompactionReason }
    | { readonly kind: "idle" }
    | { readonly kind: "summarizingBranch" }
    | { readonly kind: "working" };

/** One-way extension notification queued for the toast layer (`notify`). */
export interface SessionNotice {
    readonly id: string;
    readonly level: "error" | "info" | "warning";
    readonly message: string;
}

/** Lightweight cross-session summary held by the pool's reactive index store. */
export interface SessionPoolIndexState {
    readonly attachedIds: readonly SessionId[];
    readonly busyIds: readonly SessionId[];
    readonly pendingUiIds: readonly SessionId[];
    readonly visibleIds: readonly SessionId[];
}

/** Dependencies for {@link createSessionPool}. */
export interface SessionPoolOptions {
    readonly cache?: SessionCache | undefined;
    readonly client: SessionClient;
    /** Invoked when the server reports a session is replaced (`session:replaced`). */
    readonly onSessionReplaced?: ((prevSessionId: SessionId, nextSessionId: SessionId) => void) | undefined;
}

/**
 * Live runtime snapshot held once a `session:snapshot` has arrived.
 *
 * Grouping these fields into one optional object makes partial runtime states (such as `config`
 * without `state` or `ui`) unrepresentable at compile time.
 */
export interface SessionRuntimeSnapshot {
    readonly activityNotice?: null | SessionActivityNotice | undefined;
    readonly config: SessionConfig;
    readonly liveActivity?: SessionLiveActivity | undefined;
    readonly liveMessage: SessionSnapshot["liveMessage"];
    readonly liveToolExecutions?: Readonly<Record<string, LiveToolExecutionState>> | undefined;
    readonly pendingUiRequests: readonly SessionUiDialogRequest[];
    readonly state: SessionState;
    readonly ui: SessionUiState;
}

/** Dependencies for {@link createSessionStore}. */
export interface SessionStoreOptions {
    readonly cache?: SessionCache | undefined;
    readonly client: SessionClient;
    /** Invoked when a session is replaced by an extension (`session:replaced`). */
    readonly onReplaced?: ((prevSessionId: SessionId, nextSessionId: SessionId) => void) | undefined;
    readonly sessionId: SessionId;
}

/**
 * Transcript state of one session.
 *
 * Separating `empty` from `loaded` guarantees that `entriesVersion` and `entries` always co-exist,
 * while keeping `transcript` reference-stable during high-frequency `liveMessage` streaming.
 */
export type SessionTranscriptState =
    | {
          readonly entries: readonly CachedSessionEntry[];
          readonly entriesVersion: SessionEntriesVersion;
          readonly kind: "loaded";
          readonly leafId: null | SessionEntryId;
          readonly sync: SessionTranscriptSyncState;
      }
    | { readonly kind: "empty" };

/** Synchronization state of a loaded transcript slice. */
export type SessionTranscriptSyncState =
    { readonly kind: "error"; readonly message: string } | { readonly kind: "fetching" } | { readonly kind: "synced" };
