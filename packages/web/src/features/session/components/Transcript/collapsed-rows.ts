import type { TranscriptItem } from "../../store";

/** Turn rows the reader explicitly collapsed, keyed by row id. */
export type CollapsedRows = ReadonlySet<string>;

/** Count and first row id of a rendered row list. */
export interface RowShape {
    readonly count: number;
    readonly firstId: string | undefined;
}

/** Whether a row-list change can leave a collapsed id without its row. */
export function orphansCollapsedRows(previous: RowShape, next: RowShape): boolean {
    return next.count < previous.count || next.firstId !== previous.firstId;
}

/** Drop collapsed ids that no longer name a row, returning the same set when unchanged. */
export function removeMissingRows(collapsed: CollapsedRows, rows: readonly TranscriptItem[]): CollapsedRows {
    if (collapsed.size === 0) {
        return collapsed;
    }
    const present = new Set(rows.map((row) => row.id));
    let next: null | Set<string> = null;
    for (const rowId of collapsed) {
        if (!present.has(rowId)) {
            next ??= new Set(collapsed);
            next.delete(rowId);
        }
    }
    return next ?? collapsed;
}

/** Shape snapshot used to detect truncated prefixes or branch switches. */
export function rowShape(rows: readonly TranscriptItem[]): RowShape {
    return { count: rows.length, firstId: rows[0]?.id };
}
