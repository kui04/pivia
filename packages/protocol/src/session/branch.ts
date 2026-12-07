import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "../http/index.ts";
import { SessionIdSchema, SessionPathParamsSchema } from "./ids.ts";

/**
 * Request payload accepted by `POST /api/sessions/:id/branch`.
 *
 * A branch writes its own session file, so the client sends `session:attach` over `/ws` for the
 * returned id afterwards. Fork and clone are the same operation with different targets; the server
 * does not name either.
 */
export const SessionBranchRequestSchema = Type.Object(
    {
        /**
         * Entry the branch ends at. Omit to branch at the current leaf, which duplicates the active
         * branch; the server reads the leaf itself, because a client's copy can lag a background run.
         */
        entryId: Type.Optional(Type.String({ minLength: 1 })),
        /**
         * `"before"` ends the branch before the selected user message and returns its text; `"at"`
         * keeps the entry. Defaults to `"before"` and is ignored when `entryId` is omitted.
         */
        position: Type.Optional(Type.Union([Type.Literal("before"), Type.Literal("at")])),
    },
    { additionalProperties: false },
);

/** Request payload accepted by `POST /api/sessions/:id/branch`. */
export type SessionBranchRequest = Static<typeof SessionBranchRequestSchema>;

/** Response payload returned by `POST /api/sessions/:id/branch`. */
export const SessionBranchResponseSchema = Type.Object(
    {
        /** Text of the user message the branch starts before, for the client's editor; `null` otherwise. */
        selectedText: Type.Union([Type.String(), Type.Null()]),
        /** Branched session, which the client opens with `session:attach` on `/ws`. */
        sessionId: SessionIdSchema,
    },
    { additionalProperties: false },
);

export type SessionBranchResponse = Static<typeof SessionBranchResponseSchema>;

/** HTTP endpoint for creating a branched session file from an existing session. */
export const sessionBranchEndpoint = defineHttpEndpoint({
    method: "POST",
    path: "/api/sessions/:id/branch",
    public: false,
    schema: {
        body: SessionBranchRequestSchema,
        params: SessionPathParamsSchema,
        response: { 201: SessionBranchResponseSchema },
    },
});
