import type { SessionSnapshot } from "@pivia/protocol";

import type { CachedSessionEntry } from "@/core/cache";

import type { ProjectedTranscriptItem } from "./projection";
import type {
    LiveToolExecutionState,
    SessionImageContent,
    TranscriptNestedCallsSummary,
    TranscriptToolArguments,
    TranscriptToolKind,
    TranscriptToolPreview,
    TranscriptToolStatus,
    TranscriptToolWarning,
} from "./tool-details";
import type { TranscriptSkillBlock, TranscriptSummaryBilling } from "./transcript-helpers";

/** Optional live runtime inputs merged onto the trailing turn. */
export interface BuildTranscriptOptions {
    readonly liveMessage?: null | SessionLiveMessage | undefined;
    readonly liveToolExecutions?: Readonly<Record<string, LiveToolExecutionState>> | undefined;
    readonly runtimeActive?: boolean | undefined;
}

/** One persisted user `!` command card rendered between turns. */
export interface TranscriptBashItem {
    readonly command: BashExecutionRecord["command"];
    readonly excludeFromContext: boolean;
    readonly id: string;
    readonly kind: "bash";
    readonly output: BashExecutionRecord["output"];
    readonly status: TranscriptBashStatus;
    readonly truncation: TranscriptBashTruncation;
}

/** Terminal state of one persisted `!` command record. */
export type TranscriptBashStatus =
    | { readonly exitCode: number; readonly kind: "failed" }
    | { readonly kind: "cancelled" }
    | { readonly kind: "noExitCode" }
    | { readonly kind: "succeeded" };

/** One extension message rendered with its customType header. */
export interface TranscriptCustomItem {
    readonly customType: string;
    readonly id: string;
    readonly images: readonly SessionImageContent[];
    readonly kind: "custom";
    readonly text: string;
}

/** One top-level row rendered in the transcript list. */
export type TranscriptItem =
    | TranscriptBashItem
    | TranscriptCustomItem
    | TranscriptNoteItem
    | TranscriptNoticeItem
    | TranscriptSkillItem
    | TranscriptTurnItem
    | TranscriptUserItem;

/** One compaction or branch summary checkpoint rendered between turns. */
export interface TranscriptNoteItem {
    readonly billing?: TranscriptSummaryBilling | undefined;
    readonly id: string;
    readonly kind: "note";
    readonly text: string;
    readonly title: string;
    readonly tokensBefore?: number | undefined;
}

/** Per-view transcript builder preserving row object identity for settled entries during streaming. */
export interface TranscriptRowBuilder {
    readonly build: (
        items: readonly ProjectedTranscriptItem[],
        options?: BuildTranscriptOptions,
    ) => readonly TranscriptItem[];
    readonly droppedLeadingEntries: boolean;
}

/** One expanded `/skill:` invocation card rendered above its follow-up prompt. */
export type TranscriptSkillItem = {
    readonly id: string;
    readonly kind: "skill";
} & Readonly<Omit<TranscriptSkillBlock, "userMessage">>;

/** One chronological item inside a turn group. */
export type TranscriptStep = TranscriptReplyStep | TranscriptThinkingStep | TranscriptToolCallStep;

/** One collapsible thinking step inside a turn timeline. */
export interface TranscriptThinkingStep {
    readonly id: string;
    readonly kind: "thinking";
    readonly redacted: boolean;
    readonly streaming: boolean;
    readonly thinking: string;
}

/** Exclusive elapsed timing model for one turn or tool invocation. */
export type TranscriptTiming =
    | { readonly durationMs: null | number; readonly kind: "static" }
    | { readonly kind: "since"; readonly startedAtMs: number };

/** One collapsible tool call and its paired result inside a turn timeline. */
export interface TranscriptToolCallStep extends TranscriptToolMeta {
    readonly arguments: TranscriptToolArguments;
    readonly argumentsError: null | string;
    readonly id: string;
    readonly images: readonly SessionImageContent[];
    readonly kind: "toolCall";
    readonly nestedCalls: null | TranscriptNestedCallsSummary;
    readonly output: string;
    readonly preview: TranscriptToolPreview;
    readonly status: TranscriptToolStatus;
    readonly timing: TranscriptTiming;
    readonly toolName: string;
    readonly warnings: readonly TranscriptToolWarning[];
}

/** Classification and argument digest extracted for one tool call. */
export interface TranscriptToolMeta {
    readonly summary: string;
    readonly toolKind: TranscriptToolKind;
}

/** One complete agent response cycle between user prompts. */
export interface TranscriptTurnItem {
    readonly diagnosticsNotice?: string | undefined;
    readonly finalReply: null | string;
    readonly id: string;
    readonly kind: "turn";
    readonly outcome: TranscriptTurnOutcome;
    readonly steps: readonly TranscriptStep[];
    readonly streaming: boolean;
    readonly timing: TranscriptTiming;
}

/** Terminal outcome for one agent turn group. */
export type TranscriptTurnOutcome =
    | { readonly kind: "aborted"; readonly message: string }
    | { readonly kind: "completed" }
    | { readonly kind: "deferred" }
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "open" }
    | { readonly kind: "truncated" };

/** One user prompt rendered as a right-aligned bubble. */
export interface TranscriptUserItem {
    readonly id: string;
    readonly images: readonly SessionImageContent[];
    readonly kind: "user";
    readonly text: string;
}

type BashExecutionRecord = Extract<
    Extract<CachedSessionEntry, { readonly type: "message" }>["message"],
    { readonly role: "bashExecution" }
>;

type SessionLiveMessage = NonNullable<SessionSnapshot["liveMessage"]>;

/** Truncation state of one persisted `!` command record. */
type TranscriptBashTruncation =
    { readonly fullOutputPath: null | string; readonly kind: "truncated" } | { readonly kind: "none" };

/** Compact non-collapsible inline notice (such as `cache_warm`). */
interface TranscriptNoticeItem {
    readonly id: string;
    readonly kind: "notice";
    readonly text: string;
}

/** One intermediate assistant reply rendered directly inside the turn timeline. */
interface TranscriptReplyStep {
    readonly id: string;
    readonly kind: "reply";
    readonly streaming: boolean;
    readonly text: string;
}
