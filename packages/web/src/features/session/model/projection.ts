import type { CachedSessionEntry } from "@/core/cache";

/**
 * Browser-safe transcript projection produced from cached session entries.
 *
 * Mirrors active-branch, compaction, and `context_edit` rules without importing SDK Node modules.
 */
export type ProjectedTranscriptItem =
    | {
          readonly editedContent?: ContextEditableContent | undefined;
          readonly entry: CachedSessionEntry;
          readonly kind: "entry";
      }
    | {
          readonly entry: CompactionEntry;
          readonly kind: "compaction";
      };
/** Options controlling how {@link projectSessionTranscript} walks the entry tree. */
export interface ProjectTranscriptOptions {
    /** Tip entry id to project; omit to follow the last entry, or `null` for an empty branch. */
    readonly leafId?: null | string | undefined;
}
type CompactionEntry = Extract<CachedSessionEntry, { readonly type: "compaction" }>;

type ContextEditableContent = NonNullable<ContextEditEntry["replacement"]>["content"];

type ContextEditEntry = Extract<CachedSessionEntry, { readonly type: "context_edit" }>;

/**
 * Project raw session entries into a compaction-aware, context-edit-aware list for UI rendering.
 */
export function projectSessionTranscript(
    entries: readonly CachedSessionEntry[],
    options?: ProjectTranscriptOptions,
): readonly ProjectedTranscriptItem[] {
    const byId = new Map<string, CachedSessionEntry>();
    for (const entry of entries) {
        byId.set(entry.id, entry);
    }

    const path = buildEntryPath(entries, byId, options?.leafId);

    const { compaction, visible: activeEntries } = resolveVisibleEntries(path);

    const editsByTargetId = new Map<string, ContextEditEntry>();
    for (const entry of activeEntries) {
        if (entry.type === "context_edit") {
            editsByTargetId.set(entry.targetId, entry);
        }
    }

    const items: ProjectedTranscriptItem[] = [];
    for (const [index, entry] of activeEntries.entries()) {
        if (index === 0 && compaction !== null && entry.id === compaction.id) {
            items.push({ entry: compaction, kind: "compaction" });
            continue;
        }
        const editResult = resolveEditedContent(entry, editsByTargetId.get(entry.id));
        if (editResult.omitted) {
            continue;
        }
        items.push({
            entry,
            kind: "entry",
            ...(editResult.editedContent === undefined ? {} : { editedContent: editResult.editedContent }),
        });
    }

    return items;
}

function buildEntryPath(
    entries: readonly CachedSessionEntry[],
    byId: ReadonlyMap<string, CachedSessionEntry>,
    leafIdOption: null | string | undefined,
): readonly CachedSessionEntry[] {
    if (leafIdOption === null) {
        return [];
    }
    const leaf = (leafIdOption !== undefined ? byId.get(leafIdOption) : undefined) ?? entries.at(-1);
    if (leaf === undefined) {
        return [];
    }
    const reversed: CachedSessionEntry[] = [];
    const visited = new Set<string>();
    let current: CachedSessionEntry | undefined = leaf;
    while (current !== undefined && !visited.has(current.id)) {
        visited.add(current.id);
        reversed.push(current);
        current = current.parentId !== null ? byId.get(current.parentId) : undefined;
    }
    reversed.reverse();
    return reversed;
}

function isCompactionEntry(entry: CachedSessionEntry | undefined): entry is CompactionEntry {
    return entry?.type === "compaction";
}

function isContextEditable(entry: CachedSessionEntry): boolean {
    if (entry.type === "custom_message") {
        return true;
    }
    if (entry.type !== "message") {
        return false;
    }
    const { role } = entry.message;
    return role === "assistant" || role === "toolResult" || role === "user";
}

function resolveEditedContent(
    entry: CachedSessionEntry,
    edit: ContextEditEntry | undefined,
):
    | { readonly editedContent?: ContextEditableContent | undefined; readonly omitted: false }
    | { readonly omitted: true } {
    if (edit === undefined || !isContextEditable(entry)) {
        return { omitted: false };
    }
    if (edit.replacement === null) {
        return { omitted: true };
    }
    const isAssistantOrToolResult =
        entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "toolResult");
    const content: ContextEditableContent =
        isAssistantOrToolResult && typeof edit.replacement.content === "string"
            ? [{ text: edit.replacement.content, type: "text" }]
            : edit.replacement.content;
    return { editedContent: content, omitted: false };
}

/**
 * Resolve the entries that stay in context along one path: with no compaction every entry, otherwise the
 * last checkpoint, the kept entries since its `firstKeptEntryId` (system messages stay hidden), and every
 * entry after the checkpoint.
 */
function resolveVisibleEntries(path: readonly CachedSessionEntry[]): {
    readonly compaction: CompactionEntry | null;
    readonly visible: readonly CachedSessionEntry[];
} {
    const compactionIndex = path.findLastIndex((entry) => entry.type === "compaction");
    const compaction = path[compactionIndex];
    if (!isCompactionEntry(compaction)) {
        return { compaction: null, visible: path };
    }

    const visible: CachedSessionEntry[] = [compaction];
    let foundFirstKept = false;
    for (const entry of path.slice(0, compactionIndex)) {
        if (entry.id === compaction.firstKeptEntryId) {
            foundFirstKept = true;
        }
        if (foundFirstKept && !(entry.type === "message" && entry.message.role === "system")) {
            visible.push(entry);
        }
    }
    visible.push(...path.slice(compactionIndex + 1));
    return { compaction, visible };
}
