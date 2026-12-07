import { Immutable, Type } from "typebox";
import { Value } from "typebox/value";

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

// `Type.Integer` alone also admits integers above `Number.MAX_SAFE_INTEGER`, and neither a job id nor
// a string offset can reach that range.
const JobIdSchema = Type.Integer({ maximum: Number.MAX_SAFE_INTEGER, minimum: 1 });

/**
 * Schema of {@link HighlightToken}.
 *
 * The worker copies exactly these fields from a Shiki token, so the object stays closed. A field added
 * to {@link HighlightToken} must be added here as well, or the main thread drops every result.
 */
export const HighlightTokenSchema = Type.Object(
    {
        content: Type.String(),
        /** Shiki writes `--shiki-light` and `--shiki-dark` here when `defaultColor` is false. */
        htmlStyle: Type.Optional(
            // `undefined` is a listed variant so that the static type keeps the explicit `undefined` of `HighlightToken`.
            Type.Union([Type.Record(Type.String(), Type.String()), Type.Undefined()]),
        ),
        offset: Type.Integer({ maximum: Number.MAX_SAFE_INTEGER, minimum: 0 }),
    },
    { additionalProperties: false },
);

/**
 * Schema of {@link HighlightTokenLines}.
 *
 * `Immutable` makes one array level readonly in the static type, so each level needs its own call.
 */
export const HighlightTokenLinesSchema = Immutable(Type.Array(Immutable(Type.Array(HighlightTokenSchema))));

/** Schema of {@link HighlightWorkerRequest}. */
export const HighlightWorkerRequestSchema = Type.Union([
    Type.Object({ id: JobIdSchema, kind: Type.Literal("cancel") }, { additionalProperties: false }),
    Type.Object(
        { code: Type.String(), grammarId: Type.String(), id: JobIdSchema, kind: Type.Literal("highlight") },
        { additionalProperties: false },
    ),
]);

/** Schema of {@link HighlightWorkerResponse}. */
export const HighlightWorkerResponseSchema = Type.Union([
    Type.Object({ id: JobIdSchema, kind: Type.Literal("cancelled") }, { additionalProperties: false }),
    Type.Object(
        { id: JobIdSchema, kind: Type.Literal("error"), message: Type.String() },
        { additionalProperties: false },
    ),
    Type.Object(
        { id: JobIdSchema, kind: Type.Literal("result"), tokens: HighlightTokenLinesSchema },
        { additionalProperties: false },
    ),
]);

/** Validates incoming messages in `worker.ts`; returns `undefined` when a message does not match the schema. */
export function parseHighlightWorkerRequest(value: unknown): HighlightWorkerRequest | undefined {
    return Value.Check(HighlightWorkerRequestSchema, value) ? value : undefined;
}

/** Validates worker replies received on the main thread; returns `undefined` when a message does not match the schema. */
export function parseHighlightWorkerResponse(value: unknown): HighlightWorkerResponse | undefined {
    return Value.Check(HighlightWorkerResponseSchema, value) ? value : undefined;
}
