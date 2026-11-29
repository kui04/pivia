/** A unit of work. The executor allocates the id; the worker echoes it back. */
export type HighlightJob = {
    readonly code: string;
    readonly grammarId: string;
    readonly id: number;
};

/** A token as it crosses the worker boundary. */
export type HighlightToken = {
    readonly content: string;
    /** Shiki writes `--shiki-light` and `--shiki-dark` here when `defaultColor` is false. */
    readonly htmlStyle?: Record<string, string> | undefined;
    readonly offset: number;
};

/** Tokens of one line. */
export type HighlightTokenLine = readonly HighlightToken[];

/** Tokens of the whole block, line by line. */
export type HighlightTokenLines = readonly HighlightTokenLine[];

/** Messages sent from the main thread to the Shiki highlight worker. */
export type HighlightWorkerRequest =
    { readonly id: number; readonly kind: "cancel" } | ({ readonly kind: "highlight" } & HighlightJob);

/** Messages sent back from the Shiki highlight worker to the main thread. */
export type HighlightWorkerResponse =
    | { readonly id: number; readonly kind: "cancelled" }
    | { readonly id: number; readonly kind: "error"; readonly message: string }
    | { readonly id: number; readonly kind: "result"; readonly tokens: HighlightTokenLines };

/** Validates incoming messages in `worker.ts`. */
export function parseHighlightWorkerRequest(value: unknown): HighlightWorkerRequest | undefined {
    if (!isRecord(value) || !isRequestId(value.id)) {
        return undefined;
    }
    if (value.kind === "cancel") {
        return { id: value.id, kind: "cancel" };
    }
    if (value.kind === "highlight" && typeof value.code === "string" && typeof value.grammarId === "string") {
        return { code: value.code, grammarId: value.grammarId, id: value.id, kind: "highlight" };
    }
    return undefined;
}

/** Validates worker replies received on the main thread. */
export function parseHighlightWorkerResponse(value: unknown): HighlightWorkerResponse | undefined {
    if (!isRecord(value) || !isRequestId(value.id)) {
        return undefined;
    }
    if (value.kind === "cancelled") {
        return { id: value.id, kind: "cancelled" };
    }
    if (value.kind === "error" && typeof value.message === "string") {
        return { id: value.id, kind: "error", message: value.message };
    }
    if (value.kind === "result" && isTokenMatrix(value.tokens)) {
        return { id: value.id, kind: "result", tokens: value.tokens };
    }
    return undefined;
}

function isHighlightToken(value: unknown): value is HighlightToken {
    if (!isRecord(value)) {
        return false;
    }
    if (typeof value.content !== "string" || typeof value.offset !== "number") {
        return false;
    }
    if (!Number.isSafeInteger(value.offset) || value.offset < 0) {
        return false;
    }
    return value.htmlStyle === undefined || isStringRecord(value.htmlStyle);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isRequestId(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isStringRecord(value: unknown): value is Record<string, string> {
    if (!isRecord(value)) {
        return false;
    }
    for (const entry of Object.values(value)) {
        if (typeof entry !== "string") {
            return false;
        }
    }
    return true;
}

function isTokenMatrix(value: unknown): value is HighlightTokenLines {
    if (!Array.isArray(value)) {
        return false;
    }
    for (const line of value) {
        if (!Array.isArray(line)) {
            return false;
        }
        for (const token of line) {
            if (!isHighlightToken(token)) {
                return false;
            }
        }
    }
    return true;
}
