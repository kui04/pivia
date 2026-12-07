import type { SessionSnapshot } from "@pivia/protocol";

import type { CachedSessionEntry } from "@/core/cache";

import { stripAnsi } from "@/shared/utils";

import type { ProjectedTranscriptItem } from "./projection";

import {
    buildToolPresentation,
    formatReadLineRangeSummary,
    type LiveToolExecutionState,
    type NormalizedToolResultBlock,
    readToolFilePath,
    type SessionImageContent,
    toToolArguments,
    toToolResultBlocks,
    type TranscriptNestedCallsSummary,
    type TranscriptToolArguments,
    type TranscriptToolKind,
    type TranscriptToolPreview,
    type TranscriptToolStatus,
    type TranscriptToolWarning,
} from "./tool-details";
import {
    countDroppedThinkingBlocks,
    formatCacheWarmingText,
    formatSystemNoteMeta,
    formatThinkingDropNotice,
    normalizeUsageNote,
    parseSkillBlock,
    readFiniteNumber,
    readNonEmptyString,
    readNonNegativeNumber,
    readPositiveNumber,
    readSummaryBilling,
    readUsageTotalCostUsd,
    type TranscriptSkillBlock,
    type TranscriptSummaryBilling,
} from "./transcript-helpers";

export { formatSystemNoteMeta };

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
/** Truncation state of one persisted `!` command record. */
export type TranscriptBashTruncation =
    { readonly fullOutputPath: null | string; readonly kind: "truncated" } | { readonly kind: "none" };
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
/** Compact non-collapsible inline notice (such as `cache_warm`). */
export interface TranscriptNoticeItem {
    readonly id: string;
    readonly kind: "notice";
    readonly text: string;
}
/** One intermediate assistant reply rendered directly inside the turn timeline. */
export interface TranscriptReplyStep {
    readonly id: string;
    readonly kind: "reply";
    readonly streaming: boolean;
    readonly text: string;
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

type AssistantBlock =
    | {
          readonly arguments: TranscriptToolArguments;
          readonly argumentsError: null | string;
          readonly id: string;
          readonly name: string;
          readonly type: "toolCall";
      }
    | { readonly redacted: boolean; readonly thinking: string; readonly type: "thinking" }
    | { readonly text: string; readonly type: "text" };

type AssistantEntryMessage = MessageOf<"assistant">;

type AssistantStopReason = AssistantEntryMessage["stopReason"];

interface AssistantTurnMessage {
    readonly live: boolean;
    readonly message: ViewAssistantMessage;
}

type BashExecutionRecord = MessageOf<"bashExecution">;

interface CacheWarmPlan {
    readonly cost: number;
    readonly id: string;
    readonly note: string | undefined;
}

interface CacheWarmRow {
    readonly note: string | undefined;
    readonly rowIndex: number;
    readonly totalCost: number;
}

type CustomMessageEntry = EntryOf<"custom_message">;

type EditableContent = NonNullable<ProjectedEntryItem["editedContent"]>;

type EntryOf<TType extends CachedSessionEntry["type"]> = Extract<CachedSessionEntry, { readonly type: TType }>;

interface LastBuild {
    readonly liveMessage: null | SessionLiveMessage;
    readonly liveToolExecutions: null | Readonly<Record<string, LiveToolExecutionState>>;
    readonly rows: readonly TranscriptItem[];
    readonly runtimeActive: boolean;
}

type MessageEntry = EntryOf<"message">;

type MessageOf<TRole extends MessageEntry["message"]["role"]> = Extract<
    MessageEntry["message"],
    { readonly role: TRole }
>;

type ProjectedEntryItem = Extract<ProjectedTranscriptItem, { readonly kind: "entry" }>;

type SessionLiveMessage = NonNullable<SessionSnapshot["liveMessage"]>;

type SummaryEntry = EntryOf<"branch_summary"> | EntryOf<"compaction">;

type ToolResultEntryMessage = MessageOf<"toolResult">;

type TrailingToolStepCache = Map<string, TrailingToolStepCacheEntry>;

interface TrailingToolStepCacheEntry {
    readonly assistantMessage: ViewAssistantMessage;
    readonly blockIndex: number;
    readonly canStillRun: boolean;
    readonly liveExecution: LiveToolExecutionState | undefined;
    readonly persistedResult: undefined | ViewToolResultMessage;
    readonly step: TranscriptToolCallStep;
}

interface TrailingTurnPlan {
    readonly messages: readonly TurnMessage[];
    readonly precedingUserTimestamp: null | number;
    readonly previousDroppedThinking: number;
}

interface TranscriptPlan {
    readonly assistantTimestamps: ReadonlySet<number>;
    readonly fixedRows: readonly TranscriptItem[];
    readonly lastCacheWarm: CacheWarmRow | null;
    readonly trailingTurn: TrailingTurnPlan;
    readonly trailingWarms: readonly CacheWarmPlan[];
    readonly usedTurnIds: ReadonlySet<string>;
}

interface TurnMessage {
    readonly live: boolean;
    readonly message: ViewAssistantMessage | ViewToolResultMessage;
}

interface ViewAssistantMessage {
    readonly content: readonly AssistantBlock[];
    readonly droppedThinkingBlocks: number;
    readonly durationMs: null | number;
    readonly errorMessage: null | string;
    readonly role: "assistant";
    readonly stopReason: AssistantStopReason | null;
    readonly timestamp: number;
}

interface ViewToolResultMessage {
    readonly content: readonly NormalizedToolResultBlock[];
    readonly details: unknown;
    readonly durationMs: null | number;
    readonly isError: boolean;
    readonly nestedCalls: unknown;
    readonly role: "toolResult";
    readonly timestamp: number;
    readonly toolCallId: string;
}

const SETTLED_TURN_OPTIONS: BuildTranscriptOptions = {};

const TURN_OUTCOME_BY_STOP_REASON: {
    readonly [Reason in AssistantStopReason]: (errorMessage: null | string) => TranscriptTurnOutcome;
} = {
    aborted: (errorMessage) => ({ kind: "aborted", message: readAbortMessage(errorMessage) }),
    deferred: () => ({ kind: "deferred" }),
    error: (errorMessage) => ({ kind: "error", message: formatErrorOutcomeMessage(errorMessage) }),
    length: () => ({ kind: "truncated" }),
    pending: () => ({ kind: "open" }),
    stop: () => ({ kind: "completed" }),
    toolUse: () => ({ kind: "open" }),
};

/** Build transcript rows in one shot (stories, unit tests, static callers). */
export function buildTranscript(
    items: readonly ProjectedTranscriptItem[],
    options: BuildTranscriptOptions = {},
): TranscriptItem[] {
    return materializeTranscript(planTranscript(items), options);
}

/** Create a memoizing row builder so streamed tokens only rebuild the trailing turn. */
export function createTranscriptRowBuilder(): TranscriptRowBuilder {
    let plannedFor: null | readonly ProjectedTranscriptItem[] = null;
    let plan: null | TranscriptPlan = null;
    let lastBuild: LastBuild | null = null;
    let droppedLeadingEntries = false;
    const trailingStepCache: TrailingToolStepCache = new Map();

    return {
        build: (items, options = {}) => {
            let planChanged = false;
            if (plan === null || plannedFor !== items) {
                planChanged = true;
                droppedLeadingEntries =
                    plannedFor !== null &&
                    items.length < plannedFor.length &&
                    !items.some((item) => item.entry.id === plannedFor?.[0]?.entry.id);
                plannedFor = items;
                plan = planTranscript(items);
                lastBuild = null;
                trailingStepCache.clear();
            }
            const liveMessage = options.liveMessage ?? null;
            const liveToolExecutions = options.liveToolExecutions ?? null;
            const runtimeActive = options.runtimeActive === true;
            if (
                lastBuild !== null &&
                lastBuild.liveMessage === liveMessage &&
                lastBuild.liveToolExecutions === liveToolExecutions &&
                lastBuild.runtimeActive === runtimeActive
            ) {
                return lastBuild.rows;
            }
            if (!planChanged) {
                droppedLeadingEntries = false;
            }
            const rows = materializeTranscript(plan, options, trailingStepCache);
            lastBuild = { liveMessage, liveToolExecutions, rows, runtimeActive };
            return rows;
        },
        get droppedLeadingEntries() {
            return droppedLeadingEntries;
        },
    };
}

/** Classify one tool call and extract its single-line primary argument summary. */
export function describeToolCall(name: string, args: TranscriptToolArguments): TranscriptToolMeta {
    switch (name) {
        case "bash":
        case "powershell": {
            const command = stringArg(args, "command");
            const timeout = readPositiveNumber(args.timeout);
            const summary = timeout !== undefined && command !== "" ? `${command} (timeout ${timeout}s)` : command;
            return { summary, toolKind: name };
        }
        case "codemode":
            return { summary: firstCodeLine(args), toolKind: name };
        case "edit":
        case "write":
            return { summary: readToolFilePath(args) ?? "", toolKind: name };
        case "find":
            return { summary: formatSearchSummary(args), toolKind: name };
        case "grep":
            return { summary: formatSearchSummary(args, stringArg(args, "glob")), toolKind: name };
        case "ls": {
            const path = stringArg(args, "path");
            const limit = readPositiveNumber(args.limit);
            const base = path !== "" ? path : ".";
            return { summary: limit !== undefined ? `${base} (limit ${limit})` : base, toolKind: name };
        }
        case "read": {
            const path = readToolFilePath(args) ?? "";
            const range = formatReadLineRangeSummary(args.offset, args.limit);
            return { summary: path !== "" ? `${path}${range}` : "", toolKind: name };
        }
        case "tool_search":
            return { summary: stringArg(args, "query"), toolKind: name };
        default:
            return { summary: firstScalarValue(args), toolKind: "generic" };
    }
}

function appendCacheWarmNotice(
    rows: TranscriptItem[],
    tracker: CacheWarmRow | null,
    warm: CacheWarmPlan,
): CacheWarmRow {
    if (tracker !== null && rows.length - 1 === tracker.rowIndex && tracker.note === warm.note) {
        const totalCost = tracker.totalCost + warm.cost;
        const previous = rows[tracker.rowIndex];
        if (previous?.kind === "notice") {
            rows[tracker.rowIndex] = {
                ...previous,
                text: formatCacheWarmingText(totalCost, tracker.note),
            };
        }
        return { note: tracker.note, rowIndex: tracker.rowIndex, totalCost };
    }
    rows.push({
        id: `notice-${warm.id}`,
        kind: "notice",
        text: formatCacheWarmingText(warm.cost, warm.note),
    });
    return { note: warm.note, rowIndex: rows.length - 1, totalCost: warm.cost };
}

function buildNoteItem(entry: SummaryEntry): TranscriptNoteItem {
    if (entry.type === "compaction") {
        return {
            billing: readSummaryBilling(entry.usage),
            id: `note-${entry.id}`,
            kind: "note",
            text: entry.summary.trim() || "Compacted prior conversation",
            title: "Context compacted",
            tokensBefore: entry.tokensBefore,
        };
    }
    return {
        billing: readSummaryBilling(entry.usage),
        id: `note-${entry.id}`,
        kind: "note",
        text: entry.summary.trim() || "Branch summary",
        title: "Branch summary",
    };
}

function buildToolCallStep({
    assistant,
    block,
    canStillRun,
    liveExecution,
    persistedResult,
    stepId,
}: {
    readonly assistant: ViewAssistantMessage;
    readonly block: Extract<AssistantBlock, { readonly type: "toolCall" }>;
    readonly canStillRun: boolean;
    readonly liveExecution: LiveToolExecutionState | undefined;
    readonly persistedResult: undefined | ViewToolResultMessage;
    readonly stepId: string;
}): TranscriptToolCallStep {
    const effectiveArgs =
        Object.keys(block.arguments).length === 0 &&
        liveExecution !== undefined &&
        Object.keys(liveExecution.args).length > 0
            ? liveExecution.args
            : block.arguments;
    const meta = describeToolCall(block.name, effectiveArgs);

    const activeResult =
        persistedResult ??
        (liveExecution?.kind === "running"
            ? liveExecution.partialResult
            : liveExecution?.kind === "settled"
              ? liveExecution.result
              : null);

    const { images, output } = readToolResultContent(activeResult?.content ?? []);

    let status: TranscriptToolStatus;
    let timing: TranscriptTiming;
    if (persistedResult !== undefined) {
        status = persistedResult.isError ? "error" : "done";
        timing = { durationMs: computeToolDurationMs(assistant, persistedResult), kind: "static" };
    } else if (liveExecution?.kind === "settled") {
        status = liveExecution.isError ? "error" : "done";
        timing = { durationMs: liveExecution.durationMs, kind: "static" };
    } else if (assistant.stopReason === "aborted" || assistant.stopReason === "error") {
        status = "error";
        timing = { durationMs: null, kind: "static" };
    } else if (canStillRun) {
        status = "running";
        timing = { kind: "since", startedAtMs: assistant.timestamp };
    } else {
        status = "error";
        timing = { durationMs: null, kind: "static" };
    }

    const presentation = buildToolPresentation({
        args: effectiveArgs,
        argumentsError: block.argumentsError,
        details: activeResult?.details,
        hasImages: images.length > 0,
        nestedCalls: persistedResult?.nestedCalls,
        output,
        status,
        toolKind: meta.toolKind,
    });

    return {
        ...meta,
        arguments: effectiveArgs,
        argumentsError: block.argumentsError,
        id: stepId,
        images,
        kind: "toolCall",
        nestedCalls: presentation.nestedCalls,
        output: presentation.output,
        preview: presentation.preview,
        status,
        timing,
        toolName: block.name,
        warnings: presentation.warnings,
    };
}

function buildTurnItem(
    turnMessages: readonly TurnMessage[],
    precedingUserTimestamp: null | number,
    options: BuildTranscriptOptions,
    isTrailingTurn: boolean,
    previousDroppedThinking: number,
    trailingStepCache?: TrailingToolStepCache,
): { readonly nextDroppedThinking: number; readonly turn: null | TranscriptTurnItem } {
    const assistantMessages: AssistantTurnMessage[] = [];
    const toolResults = new Map<string, ViewToolResultMessage>();

    for (const item of turnMessages) {
        if (item.message.role === "assistant") {
            assistantMessages.push({ live: item.live, message: item.message });
        } else if (item.message.toolCallId !== "") {
            toolResults.set(item.message.toolCallId, item.message);
        }
    }

    const firstAssistant = assistantMessages[0];
    const lastAssistant = assistantMessages.at(-1);
    if (firstAssistant === undefined || lastAssistant === undefined) {
        return { nextDroppedThinking: previousDroppedThinking, turn: null };
    }

    const lastMessage = lastAssistant.message;
    const canStillRun = isTrailingTurn && options.runtimeActive === true;
    const isFinalReplyTurn =
        !lastAssistant.live &&
        (lastMessage.stopReason === null ||
            lastMessage.stopReason === "deferred" ||
            lastMessage.stopReason === "length" ||
            lastMessage.stopReason === "stop");
    const lastContent = lastMessage.content;
    const hasPendingTrailingTool =
        lastContent.at(-1)?.type === "toolCall" &&
        !lastMessage.content.some((block) => block.type === "text" && block.text.trim() !== "");
    const extractFinalText = !hasPendingTrailingTool && (isFinalReplyTurn || (lastAssistant.live && !canStillRun));

    const steps: TranscriptStep[] = [];
    const seenToolIds = new Set<string>();
    let finalReply: null | string = null;
    let runningDroppedThinking = previousDroppedThinking;
    let noticedDroppedThinking: null | number = null;

    for (let assistantIndex = 0; assistantIndex < assistantMessages.length; assistantIndex += 1) {
        const entry = assistantMessages[assistantIndex];
        if (entry === undefined) {
            continue;
        }
        const assistant = entry.message;
        const isLastAssistant = assistantIndex === assistantMessages.length - 1;
        const isStreamingAssistant = entry.live && canStillRun;
        const finalTextParts: string[] = [];

        if (!entry.live) {
            const totalDropped = assistant.droppedThinkingBlocks;
            if (totalDropped > runningDroppedThinking) {
                noticedDroppedThinking = (noticedDroppedThinking ?? 0) + (totalDropped - runningDroppedThinking);
            }
            runningDroppedThinking = totalDropped;
        }

        for (let blockIndex = 0; blockIndex < assistant.content.length; blockIndex += 1) {
            const block = assistant.content[blockIndex];
            if (block === undefined) {
                continue;
            }
            const isTrailingBlock = isStreamingAssistant && blockIndex === assistant.content.length - 1;
            const stepPrefix = `${assistant.timestamp}-${assistantIndex}-${blockIndex}`;

            if (block.type === "thinking") {
                if (block.thinking.trim() === "" && !block.redacted && !isTrailingBlock) {
                    continue;
                }
                steps.push({
                    id: `${stepPrefix}-thinking`,
                    kind: "thinking",
                    redacted: block.redacted,
                    streaming: isTrailingBlock,
                    thinking: block.thinking,
                });
            } else if (block.type === "text") {
                if (isLastAssistant && extractFinalText) {
                    if (block.text.trim() !== "") {
                        finalTextParts.push(block.text.trim());
                    }
                } else if (block.text.trim() !== "" || isTrailingBlock) {
                    steps.push({
                        id: `${stepPrefix}-reply`,
                        kind: "reply",
                        streaming: isTrailingBlock,
                        text: block.text.trim(),
                    });
                }
            } else {
                const persistedResult = toolResults.get(block.id);
                const liveExecution =
                    persistedResult === undefined && canStillRun && isLastAssistant && block.id !== ""
                        ? options.liveToolExecutions?.[block.id]
                        : undefined;
                const stepCanStillRun = persistedResult === undefined && canStillRun && isLastAssistant;

                let stepId = block.id !== "" ? block.id : `${stepPrefix}-tool`;
                if (seenToolIds.has(stepId)) {
                    stepId = `${stepId}-${stepPrefix}`;
                }
                seenToolIds.add(stepId);

                const stepInput = {
                    assistant,
                    block,
                    canStillRun: stepCanStillRun,
                    liveExecution,
                    persistedResult,
                    stepId,
                };
                const step =
                    trailingStepCache === undefined
                        ? buildToolCallStep(stepInput)
                        : resolveCachedTrailingToolStep(
                              trailingStepCache,
                              stepPrefix,
                              {
                                  assistantMessage: assistant,
                                  blockIndex,
                                  canStillRun: stepCanStillRun,
                                  liveExecution,
                                  persistedResult,
                              },
                              () => buildToolCallStep(stepInput),
                          );
                steps.push(step);
            }
        }

        if (isLastAssistant && extractFinalText && finalTextParts.length > 0) {
            finalReply = finalTextParts.join("\n\n");
        }
    }

    const awaitingNextRound =
        isTrailingTurn &&
        options.runtimeActive === true &&
        (lastMessage.stopReason === "pending" || lastMessage.stopReason === "toolUse");
    const streaming =
        (lastAssistant.live && options.runtimeActive === true) ||
        awaitingNextRound ||
        steps.some((step) => step.kind === "toolCall" && step.status === "running");

    const startMs = precedingUserTimestamp ?? firstAssistant.message.timestamp;
    let settledDurationMs: null | number = null;
    if (!streaming) {
        let endMs = firstAssistant.message.timestamp;
        for (const turnMessage of turnMessages) {
            if (turnMessage.message.role === "assistant") {
                const candidate = turnMessage.message.timestamp + (turnMessage.message.durationMs ?? 0);
                if (candidate > endMs) {
                    endMs = candidate;
                }
            } else if (turnMessage.message.timestamp > endMs) {
                endMs = turnMessage.message.timestamp;
            }
        }
        if (endMs >= startMs) {
            settledDurationMs = endMs - startMs;
        }
    }

    const diagnosticsNotice =
        noticedDroppedThinking !== null ? formatThinkingDropNotice(noticedDroppedThinking) : undefined;

    return {
        nextDroppedThinking: runningDroppedThinking,
        turn: {
            diagnosticsNotice,
            finalReply,
            id: `turn-${firstAssistant.message.timestamp}`,
            kind: "turn",
            outcome: readTurnOutcome(lastMessage),
            steps,
            streaming,
            timing: streaming
                ? { kind: "since", startedAtMs: startMs }
                : { durationMs: settledDurationMs, kind: "static" },
        },
    };
}

function collapseWhitespace(value: string): string {
    return value.replace(/\s+/g, " ").trim();
}

function computeToolDurationMs(
    assistant: ViewAssistantMessage,
    result: undefined | ViewToolResultMessage,
): null | number {
    if (result === undefined) {
        return null;
    }
    if (result.durationMs !== null) {
        return result.durationMs;
    }
    return result.timestamp >= assistant.timestamp ? result.timestamp - assistant.timestamp : null;
}

function firstCodeLine(args: TranscriptToolArguments): string {
    const raw = args.code;
    if (typeof raw !== "string") {
        return "";
    }
    const line = raw
        .split(/\r?\n/)
        .map((candidate) => candidate.trim())
        .find((candidate) => candidate !== "");
    return line === undefined ? "" : collapseWhitespace(line);
}

function firstScalarValue(args: TranscriptToolArguments): string {
    for (const value of Object.values(args)) {
        if (typeof value === "string") {
            const collapsed = collapseWhitespace(value);
            if (collapsed !== "") {
                return collapsed;
            }
        } else if (typeof value === "boolean" || typeof value === "number") {
            return String(value);
        }
    }
    return "";
}

function formatErrorOutcomeMessage(errorMessage: null | string): string {
    const text = messageTextOr(errorMessage, "Assistant request failed");
    return /^error:/i.test(text) ? text : `Error: ${text}`;
}

function formatSearchSummary(args: TranscriptToolArguments, extraQualifier?: string): string {
    const pattern = stringArg(args, "pattern");
    const path = stringArg(args, "path");
    const base = pattern !== "" && path !== "" ? `${pattern} in ${path}` : pattern !== "" ? pattern : path;
    if (base === "") {
        return "";
    }
    const limit = readPositiveNumber(args.limit);
    const qualifierSuffix = extraQualifier !== undefined && extraQualifier !== "" ? ` (${extraQualifier})` : "";
    const limitSuffix = limit !== undefined ? ` (limit ${limit})` : "";
    return `${base}${qualifierSuffix}${limitSuffix}`;
}

function ignoreUnknownVariant(value: never): void {
    void value;
}

function isKnownStopReason(value: unknown): value is AssistantStopReason {
    return typeof value === "string" && Object.hasOwn(TURN_OUTCOME_BY_STOP_REASON, value);
}

function materializeTranscript(
    plan: TranscriptPlan,
    options: BuildTranscriptOptions,
    trailingStepCache?: TrailingToolStepCache,
): TranscriptItem[] {
    const live = options.liveMessage ?? null;
    const liveIsDuplicated = live !== null && plan.assistantTimestamps.has(live.timestamp);
    const messages =
        live !== null && !liveIsDuplicated
            ? [...plan.trailingTurn.messages, { live: true, message: readAssistantMessage(live, undefined) }]
            : plan.trailingTurn.messages;

    const rows = plan.fixedRows.slice();
    if (messages.length > 0) {
        const { turn } = buildTurnItem(
            messages,
            plan.trailingTurn.precedingUserTimestamp,
            options,
            true,
            plan.trailingTurn.previousDroppedThinking,
            trailingStepCache,
        );
        if (turn !== null) {
            const id = uniqueTurnId(turn.id, plan.usedTurnIds);
            rows.push(id === turn.id ? turn : { ...turn, id });
        }
    }

    let lastCacheWarm = plan.lastCacheWarm;
    for (const warm of plan.trailingWarms) {
        lastCacheWarm = appendCacheWarmNotice(rows, lastCacheWarm, warm);
    }

    return rows;
}

function messageTextOr(text: null | string, fallback: string): string {
    const trimmed = text?.trim() ?? "";
    return trimmed === "" ? fallback : trimmed;
}

function parseIsoTimestamp(iso: string): number {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
}

function planTranscript(items: readonly ProjectedTranscriptItem[]): TranscriptPlan {
    const fixedRows: TranscriptItem[] = [];
    const usedTurnIds = new Set<string>();
    const assistantTimestamps = new Set<number>();
    let pendingTurn: TurnMessage[] = [];
    let lastUserTimestamp: null | number = null;
    let lastDroppedThinking = 0;
    let deferredCacheWarms: CacheWarmPlan[] = [];
    let lastCacheWarm: CacheWarmRow | null = null;

    const pushCacheWarmNotice = (warm: CacheWarmPlan): void => {
        lastCacheWarm = appendCacheWarmNotice(fixedRows, lastCacheWarm, warm);
    };

    const flushTurn = (): void => {
        const warmsToFlush = deferredCacheWarms;
        deferredCacheWarms = [];
        if (pendingTurn.length > 0) {
            const { nextDroppedThinking, turn } = buildTurnItem(
                pendingTurn,
                lastUserTimestamp,
                SETTLED_TURN_OPTIONS,
                false,
                lastDroppedThinking,
            );
            pendingTurn = [];
            lastDroppedThinking = nextDroppedThinking;
            lastUserTimestamp = null;
            if (turn !== null) {
                const id = uniqueTurnId(turn.id, usedTurnIds);
                usedTurnIds.add(id);
                fixedRows.push(id === turn.id ? turn : { ...turn, id });
            }
        }
        for (const warm of warmsToFlush) {
            pushCacheWarmNotice(warm);
        }
    };

    for (const item of items) {
        if (item.kind === "compaction") {
            flushTurn();
            fixedRows.push(buildNoteItem(item.entry));
            continue;
        }

        const { entry } = item;
        switch (entry.type) {
            case "branch_summary":
                flushTurn();
                fixedRows.push(buildNoteItem(entry));
                break;

            case "compaction":
            case "context_edit":
            case "custom":
            case "label":
            case "model_change":
            case "session_info":
            case "thinking_level_change":
                break;

            case "custom_message": {
                if (!entry.display) {
                    break;
                }
                flushTurn();
                const timestamp = parseIsoTimestamp(entry.timestamp);
                fixedRows.push(readCustomItem(entry, item.editedContent));
                lastUserTimestamp = timestamp > 0 ? timestamp : null;
                break;
            }

            case "message": {
                const { message } = entry;
                switch (message.role) {
                    case "assistant": {
                        const timestamp = readFiniteNumber(message.timestamp);
                        if (timestamp !== null) {
                            assistantTimestamps.add(timestamp);
                        }
                        pendingTurn.push({ live: false, message: readAssistantMessage(message, item.editedContent) });
                        break;
                    }
                    case "bashExecution":
                        flushTurn();
                        fixedRows.push(readBashItem(entry.id, message));
                        break;
                    case "branchSummary":
                    case "compactionSummary":
                    case "custom":
                    case "system":
                        break;
                    case "toolResult":
                        pendingTurn.push({ live: false, message: readToolResultMessage(message, item.editedContent) });
                        break;
                    case "user": {
                        flushTurn();
                        const timestamp = readFiniteNumber(message.timestamp) ?? 0;
                        const { images, text } = readUserContent(item.editedContent ?? message.content);
                        const skillBlock = parseSkillBlock(text);
                        if (skillBlock !== null) {
                            fixedRows.push({
                                content: skillBlock.content,
                                id: `skill-${entry.id}`,
                                kind: "skill",
                                location: skillBlock.location,
                                name: skillBlock.name,
                            });
                            if (skillBlock.userMessage !== undefined || images.length > 0) {
                                fixedRows.push({
                                    id: `user-${entry.id}`,
                                    images,
                                    kind: "user",
                                    text: skillBlock.userMessage ?? "",
                                });
                            }
                        } else {
                            fixedRows.push({
                                id: `user-${entry.id}`,
                                images,
                                kind: "user",
                                text,
                            });
                        }
                        lastUserTimestamp = timestamp > 0 ? timestamp : null;
                        break;
                    }
                    default:
                        ignoreUnknownVariant(message);
                        break;
                }
                break;
            }

            case "usage": {
                if (entry.kind !== "cache_warm") {
                    break;
                }
                const cost = readUsageTotalCostUsd(entry.usage);
                if (cost === null) {
                    break;
                }
                const note = normalizeUsageNote(entry.note);
                if (pendingTurn.length > 0) {
                    deferredCacheWarms.push({ cost, id: entry.id, note });
                } else {
                    pushCacheWarmNotice({ cost, id: entry.id, note });
                }
                break;
            }

            default:
                ignoreUnknownVariant(entry);
                break;
        }
    }

    return {
        assistantTimestamps,
        fixedRows,
        lastCacheWarm,
        trailingTurn: {
            messages: pendingTurn,
            precedingUserTimestamp: lastUserTimestamp,
            previousDroppedThinking: lastDroppedThinking,
        },
        trailingWarms: deferredCacheWarms,
        usedTurnIds,
    };
}

function readAbortMessage(errorMessage: null | string): string {
    const text = messageTextOr(errorMessage, "Operation aborted");
    return text === "Request was aborted" ? "Operation aborted" : text;
}

function readAssistantMessage(
    message: AssistantEntryMessage,
    editedContent: EditableContent | undefined,
): ViewAssistantMessage {
    return {
        content: toAssistantBlocks(editedContent ?? message.content),
        droppedThinkingBlocks: countDroppedThinkingBlocks(message.diagnostics),
        durationMs: readNonNegativeNumber(message.durationMs),
        errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : null,
        role: "assistant",
        stopReason: isKnownStopReason(message.stopReason) ? message.stopReason : null,
        timestamp: readFiniteNumber(message.timestamp) ?? 0,
    };
}

function readBashItem(entryId: string, message: BashExecutionRecord): TranscriptBashItem {
    const exitCode = readFiniteNumber(message.exitCode);
    const fullOutputPath = readNonEmptyString(message.fullOutputPath) ?? null;
    return {
        command: typeof message.command === "string" ? message.command : "",
        excludeFromContext: message.excludeFromContext === true,
        id: `bash-${entryId}`,
        kind: "bash",
        output: stripAnsi(typeof message.output === "string" ? message.output : ""),
        status: readBashStatus(message.cancelled === true, exitCode),
        truncation: message.truncated === true ? { fullOutputPath, kind: "truncated" } : { kind: "none" },
    };
}

function readBashStatus(cancelled: boolean, exitCode: null | number): TranscriptBashStatus {
    if (cancelled) {
        return { kind: "cancelled" };
    }
    if (exitCode === null) {
        return { kind: "noExitCode" };
    }
    return exitCode === 0 ? { kind: "succeeded" } : { exitCode, kind: "failed" };
}

function readCustomItem(entry: CustomMessageEntry, editedContent: EditableContent | undefined): TranscriptCustomItem {
    const { images, text } = readUserContent(editedContent ?? entry.content);
    return {
        customType: readNonEmptyString(entry.customType) ?? "extension",
        id: `custom-${entry.id}`,
        images,
        kind: "custom",
        text,
    };
}

function readToolResultContent(blocks: readonly NormalizedToolResultBlock[]): {
    readonly images: SessionImageContent[];
    readonly output: string;
} {
    const { images, texts } = splitContentBlocks(blocks);
    return {
        images,
        output: stripAnsi(texts.join("\n").replace(/\n+$/, "")),
    };
}

function readToolResultMessage(
    message: ToolResultEntryMessage,
    editedContent: EditableContent | undefined,
): ViewToolResultMessage {
    return {
        content: toToolResultBlocks(editedContent ?? message.content),
        details: message.details,
        durationMs: readNonNegativeNumber(message.durationMs),
        isError: message.isError === true,
        nestedCalls: message.nestedCalls,
        role: "toolResult",
        timestamp: readFiniteNumber(message.timestamp) ?? 0,
        toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : "",
    };
}

function readTurnOutcome(message: ViewAssistantMessage): TranscriptTurnOutcome {
    return message.stopReason === null
        ? { kind: "completed" }
        : TURN_OUTCOME_BY_STOP_REASON[message.stopReason](message.errorMessage);
}

function readUserContent(content: unknown): { readonly images: SessionImageContent[]; readonly text: string } {
    const { images, texts } = splitContentBlocks(toToolResultBlocks(content));
    return {
        images,
        text: texts
            .map((text) => text.trim())
            .filter((text) => text !== "")
            .join("\n\n"),
    };
}

function resolveCachedTrailingToolStep(
    cache: TrailingToolStepCache,
    key: string,
    candidate: Omit<TrailingToolStepCacheEntry, "step">,
    build: () => TranscriptToolCallStep,
): TranscriptToolCallStep {
    const existing = cache.get(key);
    if (
        existing !== undefined &&
        existing.assistantMessage === candidate.assistantMessage &&
        existing.blockIndex === candidate.blockIndex &&
        existing.persistedResult === candidate.persistedResult &&
        existing.liveExecution === candidate.liveExecution &&
        existing.canStillRun === candidate.canStillRun
    ) {
        return existing.step;
    }
    const step = build();
    cache.set(key, { ...candidate, step });
    return step;
}

function splitContentBlocks(blocks: readonly NormalizedToolResultBlock[]): {
    readonly images: SessionImageContent[];
    readonly texts: string[];
} {
    const texts: string[] = [];
    const images: SessionImageContent[] = [];
    for (const block of blocks) {
        if (block.type === "text") {
            texts.push(block.text);
        } else {
            images.push(block);
        }
    }
    return { images, texts };
}

function stringArg(args: TranscriptToolArguments, key: string): string {
    const raw = args[key];
    return typeof raw === "string" ? collapseWhitespace(raw) : "";
}

function toAssistantBlock(raw: unknown): AssistantBlock | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return null;
    }
    const typed = raw as {
        readonly arguments?: unknown;
        readonly argumentsError?: unknown;
        readonly id?: unknown;
        readonly name?: unknown;
        readonly redacted?: unknown;
        readonly text?: unknown;
        readonly thinking?: unknown;
        readonly type?: unknown;
    };
    switch (typed.type) {
        case "text":
            return typeof typed.text === "string" ? { text: typed.text, type: "text" } : null;
        case "thinking":
            return typeof typed.thinking === "string"
                ? { redacted: typed.redacted === true, thinking: typed.thinking, type: "thinking" }
                : null;
        case "toolCall":
            return {
                arguments: toToolArguments(typed.arguments),
                argumentsError: typeof typed.argumentsError === "string" ? typed.argumentsError : null,
                id: typeof typed.id === "string" ? typed.id : "",
                name: readNonEmptyString(typed.name) ?? "unknown",
                type: "toolCall",
            };
        default:
            return null;
    }
}

function toAssistantBlocks(content: unknown): AssistantBlock[] {
    if (typeof content === "string") {
        return [{ text: content, type: "text" }];
    }
    return Array.isArray(content) ? content.flatMap((raw) => toAssistantBlock(raw) ?? []) : [];
}

function uniqueTurnId(turnId: string, usedTurnIds: ReadonlySet<string>): string {
    let id = turnId;
    let suffix = 1;
    while (usedTurnIds.has(id)) {
        id = `${turnId}-${suffix}`;
        suffix += 1;
    }
    return id;
}
