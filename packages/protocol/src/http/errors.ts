import { type Static, Type } from "typebox";

/**
 * Standard JSON error envelope returned by HTTP endpoints.
 *
 * The HTTP status carries the failure class, so the body only adds the human-readable detail. A
 * machine-readable code would restate the status and could drift from it.
 */
export const HttpErrorResponseSchema = Type.Object(
    {
        message: Type.String(),
    },
    { additionalProperties: false },
);

/** Standard JSON error envelope returned by HTTP endpoints. */
export type HttpErrorResponse = Static<typeof HttpErrorResponseSchema>;
