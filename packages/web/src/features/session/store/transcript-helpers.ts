import type { CachedSessionEntry } from "@/core/cache";

import { Formatter } from "@/shared/utils";

/** Parsed `<skill>` invocation metadata extracted from an expanded user prompt. */
export interface TranscriptSkillBlock {
    readonly content: string;
    readonly location: string;
    readonly name: string;
    readonly userMessage?: string | undefined;
}
/** Billed token and cost metadata extracted from compaction or branch-summary usage. */
export interface TranscriptSummaryBilling {
    readonly approxCostUsd: null | number;
    readonly billedTokens: number;
}

type AssistantEntryMessage = Extract<MessageEntry["message"], { readonly role: "assistant" }>;

type MessageEntry = Extract<CachedSessionEntry, { readonly type: "message" }>;

const COMPACTION_COST_NOTICE_MIN_USD = 0.01;
const SKILL_BLOCK_PATTERN = /^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/;

/** Exhaustive-switch guard that fails compilation when a union variant is unhandled. */
export function assertNever(value: never): never {
    throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}

/** Counts Anthropic `thinking_dropped` diagnostics recorded on one assistant message. */
export function countDroppedThinkingBlocks(diagnostics: AssistantEntryMessage["diagnostics"]): number {
    if (!Array.isArray(diagnostics)) {
        return 0;
    }
    let count = 0;
    for (const diagnostic of diagnostics) {
        if (!isRecord(diagnostic) || diagnostic.type !== "anthropic_input_transformations") {
            continue;
        }
        const details = diagnostic.details;
        if (!isRecord(details) || !Array.isArray(details.transformations)) {
            continue;
        }
        for (const transformation of details.transformations) {
            if (isRecord(transformation) && transformation.type === "thinking_dropped") {
                count += 1;
            }
        }
    }
    return count;
}

/** Format one or more adjacent `cache_warm` usage entries for display. */
export function formatCacheWarmingText(totalCostUsd: number, note: string | undefined): string {
    const safeCost = readNonNegativeNumber(totalCostUsd) ?? 0;
    const formattedCost = safeCost.toFixed(6).replace(/(\.\d{3}\d*?)0+$/, "$1");
    const normalizedNote = normalizeUsageNote(note);
    const noteSuffix = normalizedNote !== undefined ? ` (${normalizedNote})` : "";
    return `Cache warmed${noteSuffix}: $${formattedCost}`;
}

/** Format the muted subtitle beneath a compaction or branch-summary note. */
export function formatSystemNoteMeta(note: {
    readonly billing?: TranscriptSummaryBilling | undefined;
    readonly tokensBefore?: number | undefined;
}): null | string {
    const parts: string[] = [];
    const tokensBefore = readNonNegativeTokenCount(note.tokensBefore);
    if (tokensBefore !== undefined) {
        parts.push(`Compacted from ${tokensBefore.toLocaleString("en-US")} tokens`);
    }
    if (note.billing !== undefined) {
        const costSuffix = note.billing.approxCostUsd !== null ? ` (~$${note.billing.approxCostUsd.toFixed(2)})` : "";
        parts.push(`${Formatter.compactTokenCount(note.billing.billedTokens)} tokens billed${costSuffix}`);
    }
    return parts.length > 0 ? parts.join(" · ") : null;
}

/** Format the warning shown when Anthropic dropped thinking blocks in a turn. */
export function formatThinkingDropNotice(droppedCount: number): string {
    const noun = droppedCount === 1 ? "thinking block" : "thinking blocks";
    return `Anthropic dropped ${droppedCount} ${noun}`;
}

/** Narrow an unknown value to a finite number. */
export function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/** Narrow an unknown value to a plain string-keyed object record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Normalize optional `UsageEntry.note` so adjacent `cache_warm` collapsing uses exact parity. */
export function normalizeUsageNote(note: unknown): string | undefined {
    if (typeof note !== "string") {
        return undefined;
    }
    const trimmed = note.trim();
    return trimmed === "" ? undefined : trimmed;
}

/** Split a `/skill:` invocation block from the user prompt that follows it. */
export function parseSkillBlock(rawText: string): null | TranscriptSkillBlock {
    const match = SKILL_BLOCK_PATTERN.exec(rawText);
    if (match === null) {
        return null;
    }
    const [, name, location, content, userMessage] = match;
    if (name === undefined || location === undefined || content === undefined) {
        return null;
    }
    return { content, location, name, userMessage: userMessage?.trim() || undefined };
}

/** Read a finite JSON number from an untrusted value, or return `null`. */
export function readFiniteNumber(value: unknown): null | number {
    return isFiniteNumber(value) ? value : null;
}

/** Read a non-empty trimmed string, or return `undefined`. */
export function readNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
}

/** Read a finite non-negative number, or return `null`. */
export function readNonNegativeNumber(value: unknown): null | number {
    const parsed = readFiniteNumber(value);
    return parsed !== null && parsed >= 0 ? parsed : null;
}

/** Read a rounded non-negative token count, or return `undefined`. */
export function readNonNegativeTokenCount(value: unknown): number | undefined {
    const parsed = readNonNegativeNumber(value);
    return parsed === null ? undefined : Math.round(parsed);
}

/** Read a positive integer (`>= 1`) including numeric strings from legacy logs. */
export function readPositiveInteger(value: unknown): number | undefined {
    const parsed = readNumberLike(value);
    return parsed !== null && Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

/** Read a positive number including numeric strings from legacy logs. */
export function readPositiveNumber(value: unknown): number | undefined {
    const parsed = readNumberLike(value);
    return parsed !== null && parsed > 0 ? parsed : undefined;
}

/** Extract billing totals from `CompactionEntry.usage` or `BranchSummaryEntry.usage`. */
export function readSummaryBilling(usage: unknown): TranscriptSummaryBilling | undefined {
    if (!isRecord(usage)) {
        return undefined;
    }
    const billedTokens = Math.round(
        (readNonNegativeNumber(usage.input) ?? 0) +
            (readNonNegativeNumber(usage.output) ?? 0) +
            (readNonNegativeNumber(usage.cacheRead) ?? 0) +
            (readNonNegativeNumber(usage.cacheWrite) ?? 0),
    );
    const totalCost = isRecord(usage.cost) ? (readNonNegativeNumber(usage.cost.total) ?? 0) : 0;
    const approxCostUsd = totalCost >= COMPACTION_COST_NOTICE_MIN_USD ? totalCost : null;
    if (billedTokens <= 0 && approxCostUsd === null) {
        return undefined;
    }
    return { approxCostUsd, billedTokens };
}

/** Extract non-negative `cost.total` from a `UsageEntry`, or return `null`. */
export function readUsageTotalCostUsd(usage: unknown): null | number {
    if (!isRecord(usage) || !isRecord(usage.cost)) {
        return null;
    }
    return readNonNegativeNumber(usage.cost.total);
}

function readNumberLike(value: unknown): null | number {
    if (typeof value !== "string") {
        return readFiniteNumber(value);
    }
    const trimmed = value.trim();
    return trimmed === "" ? null : readFiniteNumber(Number(trimmed));
}
