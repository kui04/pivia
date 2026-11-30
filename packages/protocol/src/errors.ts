import { type Static, Type } from "typebox";

/**
 * Standard JSON error envelope returned by HTTP endpoints.
 *
 * The HTTP status carries the failure class, so the body only adds the human-readable detail. A
 * machine-readable code would restate the status and could drift from it.
 */
export const ApiErrorResponseSchema = Type.Object(
    {
        message: Type.String(),
    },
    { additionalProperties: false },
);

/** Standard JSON error envelope returned by HTTP endpoints. */
export type ApiErrorResponse = Static<typeof ApiErrorResponseSchema>;

/** Standard WebSocket close codes shared across every server and browser socket route. */
export const WS_CLOSE_CODE = {
    goingAway: 1001,
    internalError: 1011,
    normal: 1000,
    slowConsumer: 1013,
} as const;

/** One known standard WebSocket close code used by Pivia routes. */
export type WsCloseCode = (typeof WS_CLOSE_CODE)[keyof typeof WS_CLOSE_CODE];
