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

    let compaction: CompactionEntry | null = null;
    let compactionIdx = -1;
    for (let index = 0; index < path.length; index += 1) {
        const candidate = path[index];
        if (candidate?.type === "compaction") {
            compaction = candidate;
            compactionIdx = index;
        }
    }

    const activeEntries: CachedSessionEntry[] = [];
    if (compaction === null || compactionIdx < 0) {
        activeEntries.push(...path);
    } else {
        activeEntries.push(compaction);
        let foundFirstKept = false;
        for (let index = 0; index < compactionIdx; index += 1) {
            const candidate = path[index];
            if (candidate === undefined) {
                continue;
            }
            if (candidate.id === compaction.firstKeptEntryId) {
                foundFirstKept = true;
            }
            if (foundFirstKept && !(candidate.type === "message" && candidate.message.role === "system")) {
                activeEntries.push(candidate);
            }
        }
        activeEntries.push(...path.slice(compactionIdx + 1));
    }

    const editsByTargetId = new Map<string, ContextEditEntry>();
    for (const entry of activeEntries) {
        if (entry.type === "context_edit") {
            editsByTargetId.set(entry.targetId, entry);
        }
    }

    const items: ProjectedTranscriptItem[] = [];
    for (let index = 0; index < activeEntries.length; index += 1) {
        const entry = activeEntries[index];
        if (entry === undefined) {
            continue;
        }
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
