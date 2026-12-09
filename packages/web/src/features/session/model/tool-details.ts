import type { SessionCommand, SessionEvent } from "@pivia/protocol";

import { Formatter } from "@/shared/utils";

import {
    isFiniteNumber,
    isRecord,
    readNonEmptyString,
    readNonNegativeNumber,
    readPositiveInteger,
    readPositiveNumber,
} from "./transcript-helpers";

/** Input needed to derive a tool call's rich preview, nested calls, and truncation notices. */
export interface BuildToolPresentationInput {
    readonly args: TranscriptToolArguments;
    readonly argumentsError: null | string;
    readonly details: unknown;
    readonly hasImages: boolean;
    readonly nestedCalls?: unknown;
    readonly output: string;
    readonly status: TranscriptToolStatus;
    readonly toolKind: TranscriptToolKind;
}

/** Normalized payload carried by `tool_execution_update` and `tool_execution_end` wire events. */
export interface LiveToolExecutionResult {
    readonly content: readonly NormalizedToolResultBlock[];
    readonly details: unknown;
}
/** Live execution state for one top-level tool call before its persisted `toolResult` arrives. */
export type LiveToolExecutionState =
    | {
          readonly args: TranscriptToolArguments;
          readonly durationMs: null | number;
          readonly isError: ToolExecutionEndEvent["isError"];
          readonly kind: "settled";
          readonly result: LiveToolExecutionResult;
          readonly toolCallId: ToolExecutionEndEvent["toolCallId"];
          readonly toolName: ToolExecutionEndEvent["toolName"];
      }
    | {
          readonly args: TranscriptToolArguments;
          readonly kind: "running";
          readonly partialResult: LiveToolExecutionResult | null;
          readonly toolCallId: ToolExecutionStartEvent["toolCallId"];
          readonly toolName: ToolExecutionStartEvent["toolName"];
      };

/** Normalized text or image content block extracted from a user message or tool result. */
export type NormalizedToolResultBlock = { readonly text: string; readonly type: "text" } | SessionImageContent;

/** Image attachment shape carried by protocol prompts and tool results. */
export type SessionImageContent = NonNullable<Extract<SessionCommand, { readonly type: "prompt" }>["images"]>[number];

/** Summary of nested tool calls executed within a single outer tool call. */
export interface TranscriptNestedCallsSummary {
    readonly calls: readonly TranscriptNestedToolCall[];
    readonly complete: boolean;
    readonly totalCost: null | number;
}

/** Terminal status of one nested tool call inside `codemode` or persisted records. */
export type TranscriptNestedCallStatus = "cancelled" | "error" | "ok" | "running" | "unfinished";

/** Tool arguments narrowed from an untrusted wire record. */
export type TranscriptToolArguments = Readonly<Record<string, unknown>>;

/** Built-in tool category receiving dedicated icons/previews, or `generic` for extensions/MCP. */
export type TranscriptToolKind =
    "bash" | "codemode" | "edit" | "find" | "generic" | "grep" | "ls" | "powershell" | "read" | "tool_search" | "write";

/** Combined rich preview, nested calls, warnings, and normalized output for one tool call step. */
export interface TranscriptToolPresentation {
    readonly nestedCalls: null | TranscriptNestedCallsSummary;
    readonly output: string;
    readonly preview: TranscriptToolPreview;
    readonly warnings: readonly TranscriptToolWarning[];
}

/** Rich visual preview extracted for one tool invocation card. */
export type TranscriptToolPreview =
    | {
          readonly code: string;
          readonly kind: "code";
          readonly language: string | undefined;
          readonly startLine: number;
      }
    | {
          readonly code: string;
          readonly kind: "script";
          readonly language: "javascript";
      }
    | {
          readonly diff: string;
          readonly kind: "diff";
      }
    | { readonly kind: "none" };

/** Outcome of a single tool invocation step. */
export type TranscriptToolStatus = "done" | "error" | "running";

/** Actionable truncation or limit notice attached to a tool result. */
export type TranscriptToolWarning =
    { readonly kind: "fullOutput"; readonly path: string } | { readonly kind: "notice"; readonly message: string };

/** Limit notice read from one listing tool's result details. */
interface ListLimitNotice {
    /** Result field that holds the limit the server reached. */
    readonly key: "entryLimitReached" | "matchLimitReached" | "resultLimitReached";
    readonly label: string;
    /** Additional truncation fact that only some tools report. */
    readonly note?: string | undefined;
}

interface ParsedTruncationResult {
    readonly firstLineExceedsLimit: boolean;
    readonly maxBytes: number;
    readonly maxLines: number;
    readonly outputLines: number;
    readonly totalLines: number;
    readonly truncated: boolean;
    readonly truncatedBy: "bytes" | "lines" | null;
}

type ToolExecutionEndEvent = Extract<SessionEvent, { readonly type: "tool_execution_end" }>;

type ToolExecutionStartEvent = Extract<SessionEvent, { readonly type: "tool_execution_start" }>;

/** Normalized view model for one nested tool call. */
interface TranscriptNestedToolCall {
    readonly args: string;
    readonly cost: null | number;
    readonly durationMs: null | number;
    readonly error: null | string;
    readonly id: string;
    readonly name: string;
    readonly status: TranscriptNestedCallStatus;
}

const DEFAULT_MAX_BYTES = 50 * 1024;
const DEFAULT_MAX_LINES = 2000;
const READ_CONTINUATION_FOOTER =
    /\n\n\[(Showing lines \d+-\d+ of \d+[^\]]*|\d+ more lines in file\. Use offset=\d+ to continue\.)\]$/;
const CODEMODE_SCRIPT_HEADER = /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n/;

const NESTED_CALL_STATUSES: ReadonlySet<TranscriptNestedCallStatus> = new Set([
    "cancelled",
    "error",
    "ok",
    "running",
    "unfinished",
]);

const EXTENSION_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
    cjs: "javascript",
    cts: "typescript",
    mjs: "javascript",
    mts: "typescript",
};

const BASENAME_LANGUAGES: Readonly<Record<string, string>> = {
    containerfile: "dockerfile",
    dockerfile: "dockerfile",
    gnumakefile: "makefile",
    makefile: "makefile",
};

/** Build rich preview, nested calls, and truncation warnings for one tool invocation step. */
export function buildToolPresentation(input: BuildToolPresentationInput): TranscriptToolPresentation {
    const codemodeDetails = input.toolKind === "codemode" ? parseCodemodeDetails(input.details) : null;
    const nestedCalls = buildNestedCallsSummary(codemodeDetails, input.nestedCalls);

    switch (input.toolKind) {
        case "bash":
        case "powershell":
            return {
                nestedCalls,
                output: input.output,
                preview: { kind: "none" },
                warnings: buildShellWarnings(input.details),
            };
        case "codemode": {
            const warnings =
                codemodeDetails?.fullOutputPath !== undefined
                    ? [{ kind: "fullOutput" as const, path: codemodeDetails.fullOutputPath }]
                    : [];
            const code = typeof input.args.code === "string" ? input.args.code.trim() : "";
            const preview: TranscriptToolPreview =
                input.argumentsError === null && code !== ""
                    ? { code, kind: "script", language: "javascript" }
                    : { kind: "none" };
            const output =
                input.status === "error" ? input.output : input.output.replace(CODEMODE_SCRIPT_HEADER, "").trimStart();
            return { nestedCalls, output, preview, warnings };
        }
        case "edit": {
            const edit = parseEditDetails(input.details);
            const diffText = edit?.patch || edit?.diff || "";
            return {
                nestedCalls,
                output: input.output,
                preview:
                    input.status !== "error" && diffText !== "" ? { diff: diffText, kind: "diff" } : { kind: "none" },
                warnings: [],
            };
        }
        case "find":
            return buildLimitedListPresentation(input, nestedCalls, {
                key: "resultLimitReached",
                label: "Result limit",
            });
        case "generic":
        case "tool_search":
            return {
                nestedCalls,
                output: input.output,
                preview: { kind: "none" },
                warnings: [],
            };
        case "grep": {
            const details = isRecord(input.details) ? input.details : null;
            return buildLimitedListPresentation(input, nestedCalls, {
                key: "matchLimitReached",
                label: "Match limit",
                note: details?.linesTruncated === true ? "some lines truncated" : undefined,
            });
        }
        case "ls":
            return buildLimitedListPresentation(input, nestedCalls, {
                key: "entryLimitReached",
                label: "Entry limit",
            });
        case "read": {
            const read = buildReadPresentation(input);
            return { ...read, nestedCalls };
        }
        case "write":
            return {
                nestedCalls,
                output: input.output,
                preview: buildWritePreview(input),
                warnings: [],
            };
    }
}

/** Format line range suffix `(lines start-end)` for `read` argument summaries. */
export function formatReadLineRangeSummary(offsetRaw: unknown, limitRaw: unknown): string {
    const offset = readPositiveInteger(offsetRaw);
    const limit = readPositiveInteger(limitRaw);
    if (offset !== undefined && limit !== undefined) {
        return ` (lines ${offset}-${offset + limit - 1})`;
    }
    if (offset !== undefined) {
        return ` (from line ${offset})`;
    }
    if (limit !== undefined) {
        return ` (limit ${limit})`;
    }
    return "";
}

/** Resolve file path from camelCase or snake_case `read`/`write`/`edit` tool arguments. */
export function readToolFilePath(args: TranscriptToolArguments): null | string {
    return readNonEmptyString(args.path) ?? readNonEmptyString(args.file_path) ?? null;
}

/** Narrow raw wire tool arguments into an immutable key/value map. */
export function toToolArguments(raw: unknown): TranscriptToolArguments {
    return isRecord(raw) ? raw : {};
}

/** Narrow raw wire `content` blocks into normalized text and image items. */
export function toToolResultBlocks(raw: unknown): NormalizedToolResultBlock[] {
    if (typeof raw === "string") {
        return [{ text: raw, type: "text" }];
    }
    if (!Array.isArray(raw)) {
        return [];
    }
    const blocks: NormalizedToolResultBlock[] = [];
    for (const item of raw) {
        if (!isRecord(item)) {
            continue;
        }
        if (item.type === "text" && typeof item.text === "string") {
            blocks.push({ text: item.text, type: "text" });
        } else if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
            blocks.push({ data: item.data, mimeType: item.mimeType, type: "image" });
        }
    }
    return blocks;
}

function buildCodePreview(args: TranscriptToolArguments, code: string, startLine: number): TranscriptToolPreview {
    if (code === "") {
        return { kind: "none" };
    }
    const filePath = readToolFilePath(args);
    return {
        code,
        kind: "code",
        language: filePath === null ? undefined : inferLanguageHint(filePath),
        startLine,
    };
}

function buildLimitedListPresentation(
    input: BuildToolPresentationInput,
    nestedCalls: null | TranscriptNestedCallsSummary,
    limit: ListLimitNotice,
): TranscriptToolPresentation {
    const details = isRecord(input.details) ? input.details : null;
    const truncation = parseTruncationResult(details?.truncation) ?? undefined;
    const reachedLimit = readPositiveNumber(details?.[limit.key]);
    const limitMessage = reachedLimit !== undefined ? `${limit.label} reached (${reachedLimit})` : null;
    return {
        nestedCalls,
        output: input.output,
        preview: { kind: "none" },
        warnings: buildLimitWarnings(limitMessage, truncation, limit.note),
    };
}

function buildLimitWarnings(
    limitMessage: null | string,
    truncation: ParsedTruncationResult | undefined,
    extraNote?: string,
): TranscriptToolWarning[] {
    const parts: string[] = [];
    if (limitMessage !== null) {
        parts.push(limitMessage);
    }
    if (truncation?.truncated === true) {
        parts.push(`${Formatter.byteSize(truncation.maxBytes || DEFAULT_MAX_BYTES)} limit`);
    }
    if (extraNote !== undefined) {
        parts.push(extraNote);
    }
    return parts.length === 0 ? [] : [{ kind: "notice", message: `Truncated: ${parts.join(", ")}` }];
}

function buildNestedCallsSummary(
    codemode: { readonly calls: readonly TranscriptNestedToolCall[]; readonly fullOutputPath?: string } | null,
    rawNestedCalls: unknown,
): null | TranscriptNestedCallsSummary {
    const recorded = parseRecordedNestedCalls(rawNestedCalls);
    let calls: readonly TranscriptNestedToolCall[];
    let complete: boolean;

    if (codemode !== null && codemode.calls.length > 0) {
        calls = codemode.calls;
        complete = recorded?.complete ?? true;
    } else if (recorded !== null) {
        calls = recorded.calls;
        complete = recorded.complete;
    } else {
        return null;
    }

    if (calls.length === 0 && complete) {
        return null;
    }

    let pricedCount = 0;
    let totalCostSum = 0;
    for (const call of calls) {
        if (call.cost !== null && call.cost > 0) {
            pricedCount += 1;
            totalCostSum += call.cost;
        }
    }

    return {
        calls,
        complete,
        totalCost: pricedCount > 1 ? totalCostSum : null,
    };
}

function buildReadPresentation(
    input: BuildToolPresentationInput,
): Pick<TranscriptToolPresentation, "output" | "preview" | "warnings"> {
    const truncation = isRecord(input.details) ? parseTruncationResult(input.details.truncation) : null;
    const warnings = truncation?.truncated === true ? [formatTruncationNotice(truncation, true)] : [];

    if (
        input.status === "error" ||
        input.hasImages ||
        input.output === "" ||
        truncation?.firstLineExceedsLimit === true
    ) {
        return { output: input.output, preview: { kind: "none" }, warnings };
    }

    const match = READ_CONTINUATION_FOOTER.exec(input.output);
    const code = match === null ? input.output : input.output.slice(0, match.index);
    if (match !== null && match[1] !== undefined && warnings.length === 0) {
        warnings.push({ kind: "notice", message: match[1] });
    }

    return {
        output: input.output,
        preview: buildCodePreview(input.args, code, readPositiveInteger(input.args.offset) ?? 1),
        warnings,
    };
}

function buildShellWarnings(rawDetails: unknown): TranscriptToolWarning[] {
    if (!isRecord(rawDetails)) {
        return [];
    }
    const warnings: TranscriptToolWarning[] = [];
    const fullOutputPath = readNonEmptyString(rawDetails.fullOutputPath);
    if (fullOutputPath !== undefined) {
        warnings.push({ kind: "fullOutput", path: fullOutputPath });
    }
    const truncation = parseTruncationResult(rawDetails.truncation);
    if (truncation?.truncated === true) {
        warnings.push(formatTruncationNotice(truncation, false));
    }
    return warnings;
}

function buildWritePreview(input: BuildToolPresentationInput): TranscriptToolPreview {
    if (input.status === "error" || input.argumentsError !== null || typeof input.args.content !== "string") {
        return { kind: "none" };
    }
    // Strip a single trailing EOF newline so CodeBlock does not render a trailing blank line.
    const normalized = input.args.content.replace(/\r\n/g, "\n").replace(/\n$/, "");
    return buildCodePreview(input.args, normalized, 1);
}

function formatRecordArgs(rawArgs: unknown, rawBytes: unknown): string {
    if (isRecord(rawArgs)) {
        return JSON.stringify(rawArgs);
    }
    const bytes = readNonNegativeNumber(rawBytes);
    if (bytes !== null) {
        return `(${Formatter.byteSize(bytes)} args)`;
    }
    return "";
}

function formatTruncationNotice(
    truncation: ParsedTruncationResult,
    includeMaxLinesLimit: boolean,
): TranscriptToolWarning {
    if (truncation.firstLineExceedsLimit) {
        return {
            kind: "notice",
            message: `First line exceeds ${Formatter.byteSize(truncation.maxBytes || DEFAULT_MAX_BYTES)} limit`,
        };
    }
    if (truncation.truncatedBy === "lines") {
        const suffix = includeMaxLinesLimit ? ` (${truncation.maxLines || DEFAULT_MAX_LINES} line limit)` : "";
        return {
            kind: "notice",
            message: `Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines${suffix}`,
        };
    }
    return {
        kind: "notice",
        message: `Truncated: ${truncation.outputLines} lines shown (${Formatter.byteSize(truncation.maxBytes || DEFAULT_MAX_BYTES)} limit)`,
    };
}

function inferLanguageHint(filePath: string): string | undefined {
    const trimmed = filePath.trim();
    const slashIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    const basename = slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
    const byBasename = BASENAME_LANGUAGES[basename.toLowerCase()];
    if (byBasename !== undefined) {
        return byBasename;
    }
    const dotIndex = basename.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === basename.length - 1) {
        return undefined;
    }
    const ext = basename.slice(dotIndex + 1).toLowerCase();
    return EXTENSION_LANGUAGE_ALIASES[ext] ?? ext;
}

function parseAllowedStatus(raw: unknown): TranscriptNestedCallStatus | undefined {
    return typeof raw === "string" && NESTED_CALL_STATUSES.has(raw as TranscriptNestedCallStatus)
        ? (raw as TranscriptNestedCallStatus)
        : undefined;
}

function parseCodemodeDetails(
    raw: unknown,
): { readonly calls: readonly TranscriptNestedToolCall[]; readonly fullOutputPath?: string } | null {
    if (!isRecord(raw) || !Array.isArray(raw.calls)) {
        return null;
    }
    const calls: TranscriptNestedToolCall[] = [];
    for (const entry of raw.calls) {
        if (!isRecord(entry)) {
            continue;
        }
        const base = readNestedCallBase(entry);
        if (base === null || typeof entry.args !== "string") {
            continue;
        }
        calls.push({ ...base, args: entry.args, cost: readPositiveNumber(entry.cost) ?? null });
    }
    const fullOutputPath = readNonEmptyString(raw.fullOutputPath);
    return {
        calls,
        ...(fullOutputPath === undefined ? {} : { fullOutputPath }),
    };
}

function parseEditDetails(raw: unknown): { readonly diff: string; readonly patch: string } | null {
    if (!isRecord(raw)) {
        return null;
    }
    const patch = readNonEmptyString(raw.patch) ?? "";
    const diff = readNonEmptyString(raw.diff) ?? "";
    return patch === "" && diff === "" ? null : { diff, patch };
}

function parseRecordedNestedCalls(
    raw: unknown,
): { readonly calls: readonly TranscriptNestedToolCall[]; readonly complete: boolean } | null {
    if (!isRecord(raw) || !Array.isArray(raw.calls) || typeof raw.complete !== "boolean") {
        return null;
    }
    const calls: TranscriptNestedToolCall[] = [];
    for (const entry of raw.calls) {
        if (!isRecord(entry)) {
            continue;
        }
        const base = readNestedCallBase(entry);
        if (base === null) {
            continue;
        }
        calls.push({ ...base, args: formatRecordArgs(entry.arguments, entry.argumentsBytes), cost: null });
    }
    return { calls, complete: raw.complete };
}

function parseTruncationResult(raw: unknown): null | ParsedTruncationResult {
    if (!isRecord(raw) || typeof raw.truncated !== "boolean") {
        return null;
    }
    const { truncatedBy } = raw;
    if (truncatedBy !== "bytes" && truncatedBy !== "lines" && truncatedBy !== null) {
        return null;
    }
    if (
        !isFiniteNumber(raw.totalLines) ||
        !isFiniteNumber(raw.outputLines) ||
        typeof raw.firstLineExceedsLimit !== "boolean" ||
        !isFiniteNumber(raw.maxLines) ||
        !isFiniteNumber(raw.maxBytes)
    ) {
        return null;
    }
    return {
        firstLineExceedsLimit: raw.firstLineExceedsLimit,
        maxBytes: raw.maxBytes,
        maxLines: raw.maxLines,
        outputLines: raw.outputLines,
        totalLines: raw.totalLines,
        truncated: raw.truncated,
        truncatedBy,
    };
}

/** Identity and outcome fields shared by every nested-call record, or `null` when the identity is unusable. */
function readNestedCallBase(
    entry: Readonly<Record<string, unknown>>,
): null | Omit<TranscriptNestedToolCall, "args" | "cost"> {
    const id = typeof entry.id === "string" ? entry.id : undefined;
    const name = readNonEmptyString(entry.name);
    const status = parseAllowedStatus(entry.status);
    if (id === undefined || name === undefined || status === undefined) {
        return null;
    }
    return {
        durationMs: readNonNegativeNumber(entry.durationMs),
        error: readNonEmptyString(entry.error) ?? null,
        id,
        name,
        status,
    };
}
