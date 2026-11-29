import { type Static, Type } from "typebox";

/**
 * Closed set of machine-readable error kinds returned by HTTP endpoints.
 *
 * A kind names the failure, not the HTTP status: `"not_found"` can arrive with 404 for one route
 * and with 200 for a lookup response. `message` carries the human-readable detail.
 */
export const API_ERROR_KINDS = [
    "conflict",
    "invalid_request",
    "unauthorized",
    "invalid_credentials",
    "rate_limited",
    "not_found",
    "directory_not_found",
    "internal_error",
] as const;

/** One machine-readable error kind. */
export type ApiErrorKind = (typeof API_ERROR_KINDS)[number];

/** Standard JSON error envelope returned by HTTP endpoints. */
export const ApiErrorResponseSchema = Type.Object(
    {
        error: Type.Enum(API_ERROR_KINDS),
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
