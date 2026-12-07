import type { TObject, TUnion } from "typebox";

import { type Static, Type } from "typebox";

import type { PathParamSchema } from "../http/endpoint.ts";

/** One WebSocket endpoint: path, upgrade-request schema, and the messages of both directions. */
export interface WsEndpoint<TPattern extends string = string> {
    /** Union of every message a client may send on this socket. */
    readonly clientMessages: TUnion;
    readonly handshake: WsHandshakeSchema<TPattern>;
    /** Union of every message the server may send on this socket, in any order. */
    readonly messages: TUnion;
    readonly path: TPattern;
}

/** Upgrade-request schema of one WebSocket endpoint. */
export interface WsHandshakeSchema<TPattern extends string> {
    readonly params?: PathParamSchema<TPattern> | undefined;
    readonly querystring?: TObject | undefined;
}

/** Type-check a WebSocket descriptor and keep its literal path type, so the client can check parameters. */
export function defineWsEndpoint<const TPattern extends string, const TEndpoint extends WsEndpoint<TPattern>>(
    endpoint: { readonly path: TPattern } & TEndpoint,
): TEndpoint {
    return endpoint;
}

/**
 * Interval of the application-level heartbeat on every WebSocket stream.
 *
 * Browser code cannot see the control frames of a ping, so both peers send this message instead and
 * each side resets its silence timer on any frame it receives.
 */
export const WS_HEARTBEAT_INTERVAL_MS = 15_000;

/** Silence after which a client reconnects; a re-anchor costs one snapshot slice, so this side is quick. */
export const WS_HEARTBEAT_TIMEOUT_MS = 3 * WS_HEARTBEAT_INTERVAL_MS;

/** Silence after which the server drops a socket; a hidden tab batches its timers to about one per minute. */
export const WS_HEARTBEAT_RELEASE_TIMEOUT_MS = 8 * WS_HEARTBEAT_INTERVAL_MS;

/**
 * One application-level heartbeat.
 *
 * Arrival is the whole information, so neither side answers it and the literal needs no stream
 * prefix: every stream sends the same message in both directions.
 */
export const HeartbeatMessageSchema = Type.Object(
    {
        type: Type.Literal("heartbeat"),
    },
    { additionalProperties: false },
);

/** One application-level heartbeat. */
export type HeartbeatMessage = Static<typeof HeartbeatMessageSchema>;

/** Standard WebSocket close codes shared across every server and browser socket route. */
export const WS_CLOSE_CODE = {
    goingAway: 1001,
    internalError: 1011,
    normal: 1000,
    slowConsumer: 1013,
} as const;

/** One known standard WebSocket close code used by Pivia routes. */
export type WsCloseCode = (typeof WS_CLOSE_CODE)[keyof typeof WS_CLOSE_CODE];

/** Correlation identifier attached to client WebSocket requests and their replies. */
export const WsRequestIdSchema = Type.String({ minLength: 1 });

/** Correlation identifier attached to client WebSocket requests and their replies. */
export type WsRequestId = Static<typeof WsRequestIdSchema>;

/** Machine-readable failure classes returned in a `ws:error` frame. */
export const WsErrorCodeSchema = Type.Union([
    Type.Literal("already_attached"),
    Type.Literal("internal_error"),
    Type.Literal("invalid_request"),
    Type.Literal("not_attached"),
    Type.Literal("not_found"),
    Type.Literal("rejected"),
]);

/** Machine-readable failure classes returned in a `ws:error` frame. */
export type WsErrorCode = Static<typeof WsErrorCodeSchema>;

/** Error message sent over the client WebSocket when a frame or request fails. */
export const WsErrorMessageSchema = Type.Object(
    {
        code: WsErrorCodeSchema,
        message: Type.String(),
        requestId: Type.Optional(WsRequestIdSchema),
        type: Type.Literal("ws:error"),
    },
    { additionalProperties: false },
);

/** Error message sent over the client WebSocket when a frame or request fails. */
export type WsErrorMessage = Static<typeof WsErrorMessageSchema>;

/** Primary WebSocket subprotocol selected by the server during handshake. */
export const WS_SUBPROTOCOL = "pivia.v1";

/** Prefix for passing a session token inside `Sec-WebSocket-Protocol` during handshake. */
export const WS_AUTH_TOKEN_PROTOCOL_PREFIX = "pivia.token.";
