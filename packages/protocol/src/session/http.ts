import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "../endpoint.ts";
import { SessionSummarySchema } from "../workspace/summary.ts";
import { SessionCommandResponseSchema, SessionCommandSchema, SessionUiResponseSchema } from "./commands.ts";
import { SessionConfigSchema } from "./config.ts";
import { SessionPathParamsSchema } from "./ids.ts";
import { SessionTranscriptQuerySchema, SessionTranscriptSchema } from "./transcript.ts";

/** Request payload accepted by `POST /api/sessions`. */
export const CreateSessionRequestSchema = Type.Object(
    {
        /** When true, creates the directory recursively if it does not exist yet. */
        createDirectory: Type.Optional(Type.Boolean()),
        /** Existing absolute directory, or the directory to create when `createDirectory` is true. */
        cwd: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
);

/** Request payload accepted by `POST /api/sessions`. */
export type CreateSessionRequest = Static<typeof CreateSessionRequestSchema>;

/** Response payload returned by `POST /api/sessions` on success. */
export const CreateSessionResponseSchema = Type.Object(
    {
        session: SessionSummarySchema,
    },
    { additionalProperties: false },
);

/** Response payload returned by `POST /api/sessions` on success. */
export type CreateSessionResponse = Static<typeof CreateSessionResponseSchema>;

/**
 * Session endpoints.
 *
 * A session runtime lives while a client is attached or while its run is still active: opening
 * `/ws/sessions/:id` attaches, closing the socket detaches, and a detached runtime keeps working in
 * the background until the run settles.
 */
export const sessionEndpoints = {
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

    sessionCreate: defineHttpEndpoint({
        method: "POST",
        path: "/api/sessions",
        public: false,
        schema: {
            body: CreateSessionRequestSchema,
            response: { 201: CreateSessionResponseSchema },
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
