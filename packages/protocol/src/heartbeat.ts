import { type Static, Type } from "typebox";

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
