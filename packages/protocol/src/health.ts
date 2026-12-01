import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "./http/index.ts";

/** Response payload returned by `GET /api/health`. */
export const HealthResponseSchema = Type.Object(
    {
        status: Type.Literal("ok"),
        version: Type.String(),
    },
    { additionalProperties: false },
);

export type HealthResponse = Static<typeof HealthResponseSchema>;

/** Health endpoint; kept public so a client can probe the server before it authenticates. */
export const healthHttpEndpoints = {
    health: defineHttpEndpoint({
        method: "GET",
        path: "/api/health",
        public: true,
        schema: {
            response: { 200: HealthResponseSchema },
        },
    }),
};
