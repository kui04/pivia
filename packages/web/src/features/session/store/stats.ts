import type { CachedSessionEntry } from "@/core/cache";

/** Cost and token totals grouped per `provider/model` or `Tools/summaries` bucket. */
export interface SessionModelCostBreakdown {
    readonly cost: number;
    readonly key: string;
    readonly tokens: number;
}

/**
 * Token, cost, message, and per-model summary derived from synced session entries.
 *
 * Matches Pi's `/session` command (`getSessionStats()` + `getUsageCostBreakdown()`).
 */
export interface SessionStatsSummary {
    readonly assistantMessages: number;
    /** Session-wide prompt cache hit rate percentage (`0..100`), or `null` when no cache activity exists. */
    readonly cacheHitRate: null | number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly cost: number;
    readonly input: number;
    /** Per-model cost and token totals sorted by descending cost (`Tools/summaries` included when non-zero). */
    readonly models: readonly SessionModelCostBreakdown[];
    readonly output: number;
    /** Total prompt volume (`input + cacheRead + cacheWrite`). */
    readonly promptTokens: number;
    readonly toolCalls: number;
    readonly toolResults: number;
    readonly totalMessages: number;
    /** Total tokens across input, cache, and output (`promptTokens + output`). */
    readonly totalTokens: number;
    /** Uncached prompt tokens (`input + cacheWrite`). */
    readonly uncachedInput: number;
    readonly userMessages: number;
    // TODO(protocol): add cacheWarmingStatus, cacheWaste, and provider usage quotas when exposed by @pivia/protocol.
}

interface MutableUsageTotals {
    cacheRead: number;
    cacheWrite: number;
    cost: number;
    input: number;
    output: number;
}

interface UsageShape {
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly cost: { readonly total: number };
    readonly input: number;
    readonly output: number;
}

/**
 * Aggregate synced session entries into `/session` statistics and multi-model cost breakdown.
 */
export function summarizeSessionStats(entries: readonly CachedSessionEntry[]): SessionStatsSummary {
    const totals = createTotals();
    const buckets = new Map<string, MutableUsageTotals>();
    let userMessages = 0;
    let assistantMessages = 0;
    let toolCalls = 0;
    let toolResults = 0;
    let totalMessages = 0;

    for (const entry of entries) {
        if (entry.type === "usage") {
            addUsage(totals, entry.usage);
            recordBucket(buckets, `${entry.provider}/${entry.model}`, entry.usage);
            continue;
        }
        if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage !== undefined) {
            addUsage(totals, entry.usage);
            recordBucket(buckets, "Tools/summaries", entry.usage);
            if (entry.type === "compaction") {
                continue;
            }
        }
        if (entry.type !== "message") {
            continue;
        }

        totalMessages += 1;
        const { message } = entry;
        if (message.role === "user") {
            userMessages += 1;
            continue;
        }
        if (message.role === "toolResult") {
            toolResults += 1;
            if (message.usage !== undefined) {
                addUsage(totals, message.usage);
                recordBucket(buckets, "Tools/summaries", message.usage);
            }
            continue;
        }
        if (message.role !== "assistant") {
            continue;
        }

        assistantMessages += 1;
        toolCalls += message.content.filter((block) => block.type === "toolCall").length;
        addUsage(totals, message.usage);
        recordBucket(buckets, `${message.provider}/${message.responseModel ?? message.model}`, message.usage);
    }

    const promptTokens = totals.input + totals.cacheRead + totals.cacheWrite;
    const uncachedInput = totals.input + totals.cacheWrite;
    const totalTokens = promptTokens + totals.output;
    const cacheHitRate =
        promptTokens > 0 && (totals.cacheRead > 0 || totals.cacheWrite > 0)
            ? (totals.cacheRead / promptTokens) * 100
            : null;

    const models: SessionModelCostBreakdown[] = Array.from(buckets, ([key, bucket]) => ({
        cost: bucket.cost,
        key,
        tokens: bucket.input + bucket.output + bucket.cacheRead + bucket.cacheWrite,
    }))
        .filter((item) => item.cost > 0 || item.tokens > 0)
        .sort((a, b) => b.cost - a.cost);

    return {
        assistantMessages,
        cacheHitRate,
        cacheRead: totals.cacheRead,
        cacheWrite: totals.cacheWrite,
        cost: totals.cost,
        input: totals.input,
        models,
        output: totals.output,
        promptTokens,
        toolCalls,
        toolResults,
        totalMessages,
        totalTokens,
        uncachedInput,
        userMessages,
    };
}

function addUsage(totals: MutableUsageTotals, usage: UsageShape): void {
    totals.input += usage.input;
    totals.output += usage.output;
    totals.cacheRead += usage.cacheRead;
    totals.cacheWrite += usage.cacheWrite;
    totals.cost += usage.cost.total;
}

function createTotals(): MutableUsageTotals {
    return { cacheRead: 0, cacheWrite: 0, cost: 0, input: 0, output: 0 };
}

function recordBucket(buckets: Map<string, MutableUsageTotals>, key: string, usage: UsageShape): void {
    let bucket = buckets.get(key);
    if (bucket === undefined) {
        bucket = createTotals();
        buckets.set(key, bucket);
    }
    addUsage(bucket, usage);
}
