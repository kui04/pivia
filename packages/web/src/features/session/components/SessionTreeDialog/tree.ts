import type { CachedSessionEntry } from "@/core/cache";

/** Complete output of {@link buildSessionTreeLayout}. */
export interface SessionTreeLayout {
    readonly foldableBranchIds: readonly string[];
    readonly maxLane: number;
    readonly rows: readonly SessionTreeRow[];
}

/** Input options for {@link buildSessionTreeLayout}. */
export interface SessionTreeLayoutOptions {
    readonly entries: readonly CachedSessionEntry[];
    readonly filter: SessionTreeFilterMode;
    readonly foldedIds: ReadonlySet<string>;
    readonly labelOverrides?: ReadonlyMap<string, null | string> | undefined;
    readonly leafId: null | string;
    readonly search: string;
}

/** Semantic node category rendered in the session tree. */
export type SessionTreeNodeKind =
    "assistant" | "bash" | "branch_summary" | "compaction" | "custom_message" | "settings" | "toolResult" | "user";

/** Projected visible row in the flattened swimlane tree. */
export interface SessionTreeRow {
    readonly branchTag?: string | undefined;
    readonly canClone: boolean;
    readonly canFork: boolean;
    readonly childCount: number;
    readonly depth: number;
    readonly entryId: string;
    readonly fullText: string;
    readonly hiddenCount: number;
    readonly isBranchStart: boolean;
    readonly isCurrentLeaf: boolean;
    readonly isError: boolean;
    readonly isFoldable: boolean;
    readonly isFolded: boolean;
    readonly isForkPoint: boolean;
    readonly isLeaf: boolean;
    readonly isOnActivePath: boolean;
    readonly kind: SessionTreeNodeKind;
    readonly label?: string | undefined;
    readonly lane: number;
    readonly parentId: null | string;
    readonly parentLane: null | number;
    readonly parentRowIndex: null | number;
    readonly rowIndex: number;
    readonly searchableText: string;
    readonly timestamp: string;
    readonly title: string;
    readonly tone: SessionTreeTone;
    readonly toolName?: string | undefined;
}

interface NodePresentation {
    readonly branchTag?: string | undefined;
    readonly fullText: string;
    readonly isError: boolean;
    readonly kind: SessionTreeNodeKind;
    readonly searchableText: string;
    readonly title: string;
    readonly toolName?: string | undefined;
}

/** Filter tabs for the session tree projection (matches Pi `/tree` visibility rules). */
type SessionTreeFilterMode = "all" | "default" | "labeled-only" | "no-tools" | "user-only";

/** Swimlane color role mapped to CSS tokens in the UI layer. */
type SessionTreeTone = "branch-1" | "branch-2" | "branch-3" | "main";

interface TreeNode {
    readonly children: TreeNode[];
    readonly entry: CachedSessionEntry;
    readonly hasConversationAncestor: boolean;
    readonly hasConversationAtOrBefore: boolean;
    readonly label?: string | undefined;
    readonly meta: NodePresentation;
}

const BOOKKEEPING_TYPES = new Set<CachedSessionEntry["type"]>([
    "context_edit",
    "custom",
    "label",
    "model_change",
    "session_info",
    "thinking_level_change",
    "usage",
]);

function buildFilteredForest(
    entries: readonly CachedSessionEntry[],
    filter: SessionTreeFilterMode,
    leafId: null | string,
    labelOverrides?: ReadonlyMap<string, null | string>,
): { readonly activePath: Set<string>; readonly resolvedLeafId: null | string; readonly roots: TreeNode[] } {
    const labels = resolveLabels(entries, labelOverrides);
    const byId = new Map<string, CachedSessionEntry>();
    const byParent = new Map<null | string, CachedSessionEntry[]>();
    for (const entry of entries) {
        byId.set(entry.id, entry);
        const parentKey = entry.parentId === entry.id ? null : entry.parentId;
        const bucket = byParent.get(parentKey);
        if (bucket === undefined) {
            byParent.set(parentKey, [entry]);
        } else {
            bucket.push(entry);
        }
    }

    const activePath = new Set<string>();
    const activeChain: string[] = [];
    let cursor = leafId;
    while (cursor !== null && !activePath.has(cursor)) {
        activePath.add(cursor);
        activeChain.push(cursor);
        const nextParent = byId.get(cursor)?.parentId ?? null;
        cursor = nextParent === cursor ? null : nextParent;
    }

    const visibleIds = new Set<string>();
    const visited = new Set<string>();

    const collect = (parentId: null | string, ancestorHasConversation: boolean): TreeNode[] => {
        const out: TreeNode[] = [];
        for (const entry of byParent.get(parentId) ?? []) {
            if (visited.has(entry.id)) {
                continue;
            }
            visited.add(entry.id);
            const selfConversation = isConversationEntry(entry);
            const hasConversationAtOrBefore = ancestorHasConversation || selfConversation;
            const children = collect(entry.id, hasConversationAtOrBefore);
            const label = labels.get(entry.id);
            if (matchesFilter(entry, label, filter, leafId)) {
                visibleIds.add(entry.id);
                out.push(buildTreeNode({ ancestorHasConversation, children, entry, hasConversationAtOrBefore, label }));
            } else {
                out.push(...children);
            }
        }
        return out;
    };

    const roots = collect(null, false);
    // Guard against orphaned parent references whose parent entry is absent from the slice.
    for (const entry of entries) {
        if (entry.parentId !== null && entry.parentId !== entry.id && !byId.has(entry.parentId)) {
            if (visited.has(entry.id)) {
                continue;
            }
            visited.add(entry.id);
            const selfConversation = isConversationEntry(entry);
            const label = labels.get(entry.id);
            const children = collect(entry.id, selfConversation);
            if (matchesFilter(entry, label, filter, leafId)) {
                visibleIds.add(entry.id);
                roots.push(
                    buildTreeNode({
                        ancestorHasConversation: false,
                        children,
                        entry,
                        hasConversationAtOrBefore: selfConversation,
                        label,
                    }),
                );
            } else {
                roots.push(...children);
            }
        }
    }

    const resolvedLeafId = activeChain.find((id) => visibleIds.has(id)) ?? null;
    return { activePath, resolvedLeafId, roots };
}

/** Build one forest node, carrying its conversation context into the row projection. */
function buildTreeNode(input: {
    readonly ancestorHasConversation: boolean;
    readonly children: TreeNode[];
    readonly entry: CachedSessionEntry;
    readonly hasConversationAtOrBefore: boolean;
    readonly label: string | undefined;
}): TreeNode {
    return {
        children: input.children,
        entry: input.entry,
        hasConversationAncestor: input.ancestorHasConversation,
        hasConversationAtOrBefore: input.hasConversationAtOrBefore,
        label: input.label,
        meta: presentEntry(input.entry, input.label),
    };
}

function countSubtree(node: TreeNode): number {
    return node.children.reduce((total, child) => total + 1 + countSubtree(child), 0);
}

function extractTextBlocks(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }
    if (!Array.isArray(content)) {
        return "";
    }
    const parts: string[] = [];
    for (const block of content) {
        if (typeof block !== "object" || block === null || !("type" in block)) {
            continue;
        }
        const typed = block as { readonly text?: unknown; readonly type?: unknown };
        if (typed.type === "text" && typeof typed.text === "string") {
            parts.push(typed.text);
        }
    }
    return parts.join("\n").trim();
}

function firstLine(text: string): string {
    const line = text.trim().split(/\r?\n/u, 1)[0]?.trim() ?? "";
    return line;
}

function isConversationEntry(entry: CachedSessionEntry): boolean {
    return entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant");
}

function matchesFilter(
    entry: CachedSessionEntry,
    label: string | undefined,
    filter: SessionTreeFilterMode,
    leafId: null | string,
): boolean {
    switch (filter) {
        case "all":
            return true;
        case "default": {
            if (BOOKKEEPING_TYPES.has(entry.type)) {
                return false;
            }
            if (entry.type === "message" && entry.message.role === "assistant") {
                const hasText = extractTextBlocks(entry.message.content).length > 0;
                const isError = entry.message.stopReason === "error" || entry.message.stopReason === "aborted";
                return hasText || isError || entry.id === leafId;
            }
            return true;
        }
        case "labeled-only":
            return label !== undefined;
        case "no-tools":
            return (
                !BOOKKEEPING_TYPES.has(entry.type) && !(entry.type === "message" && entry.message.role === "toolResult")
            );
        case "user-only":
            return entry.type === "message" && entry.message.role === "user";
    }
}

function presentEntry(entry: CachedSessionEntry, label: string | undefined): NodePresentation {
    switch (entry.type) {
        case "branch_summary": {
            const summary = entry.summary.trim() || "Branch summary";
            return {
                branchTag: "branch",
                fullText: summary,
                isError: false,
                kind: "branch_summary",
                searchableText: `branch summary ${summary} ${label ?? ""}`,
                title: firstLine(summary),
            };
        }
        case "compaction": {
            const summary = entry.summary.trim() || `Compacted (${entry.tokensBefore.toLocaleString()} tokens)`;
            return {
                fullText: summary,
                isError: false,
                kind: "compaction",
                searchableText: `compaction ${summary} ${label ?? ""}`,
                title: `Compacted · ${entry.tokensBefore.toLocaleString()} tokens`,
            };
        }
        case "context_edit": {
            const op = entry.replacement === null ? "omit" : "replace";
            const text = `Context edit (${op} ${entry.targetId})`;
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `${text} ${label ?? ""}`,
                title: text,
            };
        }
        case "custom": {
            const text = `Custom entry (${entry.customType})`;
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `${text} ${label ?? ""}`,
                title: text,
            };
        }
        case "custom_message": {
            const text = extractTextBlocks(entry.content) || `[${entry.customType}]`;
            return {
                fullText: text,
                isError: false,
                kind: "custom_message",
                searchableText: `${entry.customType} ${text} ${label ?? ""}`,
                title: firstLine(text) || `[${entry.customType}]`,
            };
        }
        case "label": {
            const text = entry.label ? `Bookmark #${entry.label}` : "Cleared bookmark";
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `label ${entry.label ?? ""} ${label ?? ""}`,
                title: text,
            };
        }
        case "message": {
            return presentMessageEntry(entry.message, label);
        }
        case "model_change": {
            const text = `Model -> ${entry.provider}/${entry.modelId}`;
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `model ${entry.provider} ${entry.modelId} ${label ?? ""}`,
                title: text,
            };
        }
        case "session_info": {
            const text = entry.name ? `Session title: ${entry.name}` : "Session info";
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `title ${entry.name ?? ""} ${label ?? ""}`,
                title: text,
            };
        }
        case "thinking_level_change": {
            const text = `Thinking -> ${entry.thinkingLevel}`;
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `thinking ${entry.thinkingLevel} ${label ?? ""}`,
                title: text,
            };
        }
        case "usage": {
            const text = `Usage (${entry.kind}: ${entry.provider}/${entry.model})`;
            return {
                fullText: text,
                isError: false,
                kind: "settings",
                searchableText: `${text} ${label ?? ""}`,
                title: text,
            };
        }
    }
}

function presentMessageEntry(
    message: Extract<CachedSessionEntry, { readonly type: "message" }>["message"],
    label: string | undefined,
): NodePresentation {
    switch (message.role) {
        case "assistant": {
            const text = extractTextBlocks(message.content);
            const isError = message.stopReason === "error" || message.stopReason === "aborted";
            const errorText = message.errorMessage?.trim() ?? "";
            const toolCallText = summarizeAssistantToolCalls(message.content);
            const fullText = text || errorText || toolCallText || "(assistant)";
            const title = firstLine(fullText);
            return {
                fullText,
                isError,
                kind: "assistant",
                searchableText: `assistant ${fullText} ${label ?? ""}`,
                title,
            };
        }
        case "bashExecution": {
            const fullText = message.output ? `$ ${message.command}\n${message.output}` : `$ ${message.command}`;
            const isError = message.cancelled || (message.exitCode !== undefined && message.exitCode !== 0);
            return {
                fullText,
                isError,
                kind: "bash",
                searchableText: `bash ${message.command} ${message.output} ${label ?? ""}`,
                title: `$ ${firstLine(message.command)}`,
                toolName: "bash",
            };
        }
        case "branchSummary": {
            const summary = message.summary.trim() || "Branch summary";
            return {
                branchTag: "branch",
                fullText: summary,
                isError: false,
                kind: "branch_summary",
                searchableText: `branch summary ${summary} ${label ?? ""}`,
                title: firstLine(summary),
            };
        }
        case "compactionSummary": {
            const summary = message.summary.trim() || "Compacted";
            return {
                fullText: summary,
                isError: false,
                kind: "compaction",
                searchableText: `compaction ${summary} ${label ?? ""}`,
                title: `Compacted · ${message.tokensBefore.toLocaleString()} tokens`,
            };
        }
        case "custom": {
            const text = extractTextBlocks(message.content) || `[${message.customType}]`;
            return {
                fullText: text,
                isError: false,
                kind: "custom_message",
                searchableText: `${message.customType} ${text} ${label ?? ""}`,
                title: firstLine(text) || `[${message.customType}]`,
            };
        }
        case "toolResult": {
            const text = extractTextBlocks(message.content) || `(empty ${message.toolName} result)`;
            return {
                fullText: text,
                isError: message.isError,
                kind: "toolResult",
                searchableText: `tool ${message.toolName} ${text} ${label ?? ""}`,
                title: firstLine(text),
                toolName: message.toolName,
            };
        }
        case "user": {
            const text = extractTextBlocks(message.content) || "(image attachment)";
            return {
                fullText: text,
                isError: false,
                kind: "user",
                searchableText: `user ${text} ${label ?? ""}`,
                title: firstLine(text),
            };
        }
        default: {
            const rawRole = (message as { role?: unknown }).role;
            const roleLabel = typeof rawRole === "string" && rawRole.length > 0 ? rawRole : "message";
            const rawContent = (message as { content?: unknown }).content;
            const text = extractTextBlocks(rawContent) || `[${roleLabel}]`;
            return {
                fullText: text,
                isError: false,
                kind: "custom_message",
                searchableText: `${roleLabel} ${text} ${label ?? ""}`,
                title: firstLine(text) || `[${roleLabel}]`,
            };
        }
    }
}

function resolveLabels(
    entries: readonly CachedSessionEntry[],
    labelOverrides?: ReadonlyMap<string, null | string>,
): Map<string, string> {
    const labels = new Map<string, string>();
    for (const entry of entries) {
        if (entry.type !== "label") {
            continue;
        }
        const trimmed = entry.label?.trim();
        if (trimmed) {
            labels.set(entry.targetId, trimmed);
        } else {
            labels.delete(entry.targetId);
        }
    }
    if (labelOverrides !== undefined) {
        for (const [targetId, nextLabel] of labelOverrides) {
            const trimmed = nextLabel?.trim();
            if (trimmed) {
                labels.set(targetId, trimmed);
            } else {
                labels.delete(targetId);
            }
        }
    }
    return labels;
}

function summarizeAssistantToolCalls(content: unknown): string {
    if (!Array.isArray(content)) {
        return "";
    }
    const names: string[] = [];
    for (const block of content) {
        if (typeof block !== "object" || block === null || !("type" in block)) {
            continue;
        }
        const typed = block as { readonly name?: unknown; readonly type?: unknown };
        if (typed.type === "toolCall" && typeof typed.name === "string") {
            names.push(typed.name);
        }
    }
    return names.length === 0 ? "" : `[${names.join(", ")}]`;
}

const BRANCH_TONES: readonly SessionTreeTone[] = ["branch-1", "branch-2", "branch-3"];

/**
 * Compute flat swimlane rows for the session tree popover/dialog.
 *
 * Keeps the active branch on the primary rail while offsetting alternative side branches onto
 * numbered lanes with folding and search support.
 */
export function buildSessionTreeLayout({
    entries,
    filter,
    foldedIds,
    labelOverrides,
    leafId,
    search,
}: SessionTreeLayoutOptions): SessionTreeLayout {
    const { activePath, resolvedLeafId, roots } = buildFilteredForest(entries, filter, leafId, labelOverrides);
    const rows: SessionTreeRow[] = [];
    const foldableBranchIds: string[] = [];
    let maxLane = 0;
    let sideBranchIndex = 0;

    const rawQuery = search.trim().toLowerCase();
    const tokens = rawQuery === "" ? [] : rawQuery.split(/\s+/u).filter(Boolean);
    const searchCache = new Map<string, boolean>();

    const subtreeMatches = (node: TreeNode): boolean => {
        if (tokens.length === 0) {
            return true;
        }
        const cached = searchCache.get(node.entry.id);
        if (cached !== undefined) {
            return cached;
        }
        const haystack = `${node.meta.searchableText} ${node.label ? `#${node.label}` : ""}`.toLowerCase();
        const selfMatch = tokens.every((token) => haystack.includes(token));
        const matched = selfMatch || node.children.some(subtreeMatches);
        searchCache.set(node.entry.id, matched);
        return matched;
    };

    const walk = (
        node: TreeNode,
        lane: number,
        depth: number,
        parentRowIndex: null | number,
        parentLane: null | number,
        isBranchStart: boolean,
        inheritedTone: SessionTreeTone,
    ): number => {
        if (!subtreeMatches(node)) {
            return lane;
        }
        maxLane = Math.max(maxLane, lane);
        let maxSubtreeLane = lane;

        const visibleChildren = node.children.filter(subtreeMatches);
        const isOnActivePath = activePath.has(node.entry.id);
        const isFoldable = isBranchStart && visibleChildren.length > 0;
        if (isFoldable) {
            foldableBranchIds.push(node.entry.id);
        }

        const isFolded = tokens.length === 0 && isFoldable && foldedIds.has(node.entry.id);
        let tone: SessionTreeTone;
        if (isOnActivePath) {
            tone = "main";
        } else if (isBranchStart) {
            tone = branchToneByIndex(sideBranchIndex);
            sideBranchIndex += 1;
        } else {
            tone = inheritedTone;
        }

        const rowIndex = rows.length;
        const canFork =
            node.entry.type === "message" && node.entry.message.role === "user" && node.hasConversationAncestor;

        rows.push({
            branchTag: isBranchStart ? (node.meta.branchTag ?? "branch") : undefined,
            canClone: node.hasConversationAtOrBefore,
            canFork,
            childCount: visibleChildren.length,
            depth,
            entryId: node.entry.id,
            fullText: node.meta.fullText,
            hiddenCount: isFolded ? countSubtree(node) : 0,
            isBranchStart,
            isCurrentLeaf: node.entry.id === resolvedLeafId,
            isError: node.meta.isError,
            isFoldable,
            isFolded,
            isForkPoint: visibleChildren.length > 1,
            isLeaf: visibleChildren.length === 0,
            isOnActivePath,
            kind: node.meta.kind,
            label: node.label,
            lane,
            parentId: node.entry.parentId,
            parentLane,
            parentRowIndex,
            rowIndex,
            searchableText: node.meta.searchableText,
            timestamp: node.entry.timestamp,
            title: node.meta.title,
            tone,
            toolName: node.meta.toolName,
        });

        if (isFolded || visibleChildren.length === 0) {
            return maxSubtreeLane;
        }

        const activeIndex = visibleChildren.findIndex((child) => activePath.has(child.entry.id));
        const mainIndex = activeIndex >= 0 ? activeIndex : visibleChildren.length - 1;
        const mainChild = visibleChildren[mainIndex];

        let nextSideLane = lane + 1;
        for (let idx = 0; idx < visibleChildren.length; idx += 1) {
            if (idx === mainIndex) {
                continue;
            }
            const sideChild = visibleChildren[idx];
            if (sideChild !== undefined) {
                const usedLane = walk(sideChild, nextSideLane, depth + 1, rowIndex, lane, true, tone);
                maxSubtreeLane = Math.max(maxSubtreeLane, usedLane);
                nextSideLane = usedLane + 1;
            }
        }

        if (mainChild !== undefined) {
            maxSubtreeLane = Math.max(maxSubtreeLane, walk(mainChild, lane, depth + 1, rowIndex, lane, false, tone));
        }
        return maxSubtreeLane;
    };

    for (const root of roots) {
        walk(root, 0, 0, null, null, false, "main");
    }

    return { foldableBranchIds, maxLane, rows };
}

function branchToneByIndex(branchIndex: number): SessionTreeTone {
    return BRANCH_TONES[branchIndex % BRANCH_TONES.length] ?? "branch-1";
}
