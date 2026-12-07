/**
 * One row of a unified diff.
 *
 * The sign column and the row tint are derived from `kind`, so a row cannot say
 * "added" while carrying a minus sign or the removed tint.
 */
export type DiffLine =
    | { readonly content: string; readonly kind: "added" }
    | { readonly content: string; readonly kind: "context" }
    | { readonly content: string; readonly kind: "meta" }
    | { readonly content: string; readonly kind: "removed" };

interface HunkRange {
    readonly newLines: number;
    readonly oldLines: number;
}

type HunkState =
    { readonly kind: "inside"; readonly newLines: number; readonly oldLines: number } | { readonly kind: "outside" };

const OUTSIDE: HunkState = { kind: "outside" };

/**
 * Splits a unified diff into rows.
 *
 * A patch line starts with its sign, so the sign goes into its own column and the code
 * starts at the same x on every row. The hunk header's line counts close the hunk, which
 * keeps the next file's `---`/`+++` headers in a concatenated `diff -u` from being read as
 * removed and added code. CRLF input keeps its carriage returns out of the rendered rows.
 */
export function parseDiffLines(lines: readonly string[]): DiffLine[] {
    let hunk: HunkState = OUTSIDE;

    return lines.map((line) => {
        const text = line.endsWith("\r") ? line.slice(0, -1) : line;

        if (text.startsWith("diff --git ")) {
            hunk = OUTSIDE;
            return { content: text, kind: "meta" };
        }

        const range = parseHunkHeader(text);
        if (range !== undefined) {
            hunk = startHunk(range);
            return { content: text, kind: "meta" };
        }

        if (hunk.kind === "outside" && (text.startsWith("--- ") || text.startsWith("+++ "))) {
            return { content: text, kind: "meta" };
        }

        if (text.startsWith("+")) {
            hunk = consume(hunk, "added");
            return { content: text.slice(1), kind: "added" };
        }
        if (text.startsWith("-")) {
            hunk = consume(hunk, "removed");
            return { content: text.slice(1), kind: "removed" };
        }
        if (text.startsWith(" ")) {
            hunk = consume(hunk, "context");
            return { content: text.slice(1), kind: "context" };
        }

        return { content: text, kind: "context" };
    });
}

function consume(hunk: HunkState, kind: "added" | "context" | "removed"): HunkState {
    if (hunk.kind === "outside") {
        return hunk;
    }

    // An added row consumes a new line, a removed row an old line, and a context row both.
    const newLines = kind === "removed" ? hunk.newLines : hunk.newLines - 1;
    const oldLines = kind === "added" ? hunk.oldLines : hunk.oldLines - 1;
    return newLines <= 0 && oldLines <= 0 ? OUTSIDE : { kind: "inside", newLines, oldLines };
}

function parseHunkHeader(text: string): HunkRange | undefined {
    const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text);
    if (match === null) {
        return undefined;
    }

    return {
        newLines: match[2] === undefined ? 1 : Number(match[2]),
        oldLines: match[1] === undefined ? 1 : Number(match[1]),
    };
}

function startHunk(range: HunkRange): HunkState {
    return range.newLines === 0 && range.oldLines === 0
        ? OUTSIDE
        : { kind: "inside", newLines: range.newLines, oldLines: range.oldLines };
}
