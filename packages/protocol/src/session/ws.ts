import { type Static, Type } from "typebox";

import { defineWsEndpoint } from "../endpoint.ts";
import { WS_CLOSE_CODE } from "../errors.ts";
import { SessionPathParamsSchema } from "./ids.ts";
import { SessionClientMessageSchema, SessionMessageSchema } from "./stream.ts";
import { SessionTranscriptQuerySchema } from "./transcript.ts";

/**
 * Close codes of the session stream.
 *
 * 4400 and 4404 live in the application range. A closed or missing session is terminal for the
 * client; every other code is a transport drop that may be retried with a `since` cursor.
 */
export const SESSION_CLOSE_CODE = {
    ...WS_CLOSE_CODE,
    sessionClosed: 4400,
    sessionNotFound: 4404,
} as const;

/** One close code used by the session stream. */
export type SessionCloseCode = (typeof SESSION_CLOSE_CODE)[keyof typeof SESSION_CLOSE_CODE];

/** Handshake of the socket that creates a session. */
export const NewSessionHandshakeQuerySchema = Type.Object(
    {
        /** Absolute directory the session runs in; it must exist. */
        cwd: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
);

export type NewSessionHandshakeQuery = Static<typeof NewSessionHandshakeQuerySchema>;

/**
 * Session streams.
 *
 * A socket starts with one `session:snapshot` and receives live messages afterwards. Closing a
 * socket while its run is active detaches only that client; the run continues in the background and
 * the runtime is released once it settles.
 */
export const sessionStreamEndpoints = {
    /** Attach to an existing session. */
    session: defineWsEndpoint({
        clientMessages: SessionClientMessageSchema,
        handshake: {
            params: SessionPathParamsSchema,
            querystring: SessionTranscriptQuerySchema,
        },
        messages: SessionMessageSchema,
        path: "/ws/sessions/:id",
    }),

    /**
     * Create a session and attach this socket to it.
     *
     * Creation belongs to the socket: a session created by a request that no socket holds would
     * exist only in server memory until the client connected. The file appears with the first
     * message, so a session that never receives one disappears with its socket.
     *
     * This path shadows `/ws/sessions/:id` for the literal id `new`; generated ids are never `new`.
     */
    sessionNew: defineWsEndpoint({
        clientMessages: SessionClientMessageSchema,
        handshake: { querystring: NewSessionHandshakeQuerySchema },
        messages: SessionMessageSchema,
        path: "/ws/sessions/new",
    }),
};
