import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "../endpoint.ts";
import { SessionCommandResponseSchema, SessionCommandSchema, SessionUiResponseSchema } from "./commands.ts";
import { SessionConfigSchema } from "./config.ts";
import { SessionIdSchema, SessionPathParamsSchema } from "./ids.ts";
import { SessionTranscriptQuerySchema, SessionTranscriptSchema } from "./transcript.ts";

/**
 * Request payload accepted by `POST /api/sessions/:id/branch`.
 *
 * A branch always writes its own session file, so it can be a plain request: the client opens a
 * socket for the returned id afterwards. What the UI calls fork and clone are the same operation
 * with different targets; the server does not name either.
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
        /** Branched session, which the client opens on its own socket. */
        sessionId: SessionIdSchema,
    },
    { additionalProperties: false },
);

/** Response payload returned by `POST /api/sessions/:id/branch`. */
export type SessionBranchResponse = Static<typeof SessionBranchResponseSchema>;

/**
 * Session endpoints.
 *
 * Creating a session is not an HTTP request: it would leave the session without an owner until the
 * client connects. The socket that creates it also attaches to it, so `/ws/sessions/new` owns that
 * step.
 *
 * A session runtime lives while a client is attached or while its run is still active: opening
 * `/ws/sessions/:id` attaches, closing the socket detaches, and a detached runtime keeps working in
 * the background until the run settles.
 */
export const sessionEndpoints = {
    sessionBranch: defineHttpEndpoint({
        method: "POST",
        path: "/api/sessions/:id/branch",
        public: false,
        schema: {
            body: SessionBranchRequestSchema,
            params: SessionPathParamsSchema,
            response: { 201: SessionBranchResponseSchema },
        },
    }),

    sessionCommand: defineHttpEndpoint({
        method: "POST",
        path: "/api/sessions/:id/command",
        public: false,
        schema: {
            body: SessionCommandSchema,
            params: SessionPathParamsSchema,
            response: { 200: SessionCommandResponseSchema },
        },
    }),

    sessionConfig: defineHttpEndpoint({
        method: "GET",
        path: "/api/sessions/:id/config",
        public: false,
        schema: {
            params: SessionPathParamsSchema,
            response: { 200: SessionConfigSchema },
        },
    }),

    sessionTranscript: defineHttpEndpoint({
        method: "GET",
        path: "/api/sessions/:id/transcript",
        public: false,
        schema: {
            params: SessionPathParamsSchema,
            querystring: SessionTranscriptQuerySchema,
            response: { 200: SessionTranscriptSchema },
        },
    }),

    sessionUiResponse: defineHttpEndpoint({
        method: "POST",
        path: "/api/sessions/:id/ui-response",
        public: false,
        schema: {
            body: SessionUiResponseSchema,
            params: SessionPathParamsSchema,
            // The Pi SDK produces no result for a dialog answer, so the server replies 204.
            response: {},
        },
    }),
};
