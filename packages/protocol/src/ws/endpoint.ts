import { type Static, Type } from "typebox";

import {
    SessionRequestMessageSchema,
    SessionResponseMessageSchema,
    SessionStreamMessageSchema,
} from "../session/index.ts";
import { CatalogStreamMessageSchema } from "../workspace/index.ts";
import { defineWsEndpoint, HeartbeatMessageSchema, WsErrorMessageSchema } from "./base.ts";

/** Every message a client may send on the multiplexed `/ws` socket. */
export const WsClientMessageSchema = Type.Union([HeartbeatMessageSchema, SessionRequestMessageSchema]);

/** Every message a client may send on `/ws`. */
export type WsClientMessage = Static<typeof WsClientMessageSchema>;

/** Every message the server may send on the multiplexed `/ws` socket. */
export const WsServerMessageSchema = Type.Union([
    CatalogStreamMessageSchema,
    HeartbeatMessageSchema,
    SessionResponseMessageSchema,
    SessionStreamMessageSchema,
    WsErrorMessageSchema,
]);

/** Every message the server may send on `/ws`. */
export type WsServerMessage = Static<typeof WsServerMessageSchema>;

/**
 * Multiplexed client WebSocket endpoint.
 *
 * One socket carries the workspace catalog stream plus any number of attached sessions, and also
 * serves direct session commands and extension UI responses.
 */
export const clientWsEndpoint = defineWsEndpoint({
    clientMessages: WsClientMessageSchema,
    handshake: {},
    messages: WsServerMessageSchema,
    path: "/ws",
});
