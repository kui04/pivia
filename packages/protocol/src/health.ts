import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "./http/index.ts";

/** Stable unique identifier of a Pivia server instance, used to namespace client caches. */
export const HostIdSchema = Type.String({ minLength: 1 });

export type HostId = Static<typeof HostIdSchema>;

/** Response payload returned by `GET /api/health`. */
export const HealthResponseSchema = Type.Object(
    {
        hostId: HostIdSchema,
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
