import { defineWsEndpoint } from "../endpoint.ts";
import { WS_CLOSE_CODE } from "../errors.ts";
import { SessionPathParamsSchema } from "./ids.ts";
import { SessionMessageSchema } from "./stream.ts";
import { SessionTranscriptQuerySchema } from "./transcript.ts";

/**
 * Close codes of the session stream.
 *
 * 4400 and 4404 live in the application range (4000-4999). A closed session and a missing session
 * are terminal for the client; every other code is a transport drop that may be retried with a
 * `since` cursor.
 */
export const SESSION_CLOSE_CODE = {
    ...WS_CLOSE_CODE,
    sessionClosed: 4400,
    sessionNotFound: 4404,
} as const;

/** One close code used by the session stream. */
export type SessionCloseCode = (typeof SESSION_CLOSE_CODE)[keyof typeof SESSION_CLOSE_CODE];

/**
 * One session stream: snapshot on connect, then live messages.
 *
 * The socket owns the attachment. A socket that closes while the run is active detaches only this
 * client: the run continues in the background, and the runtime is released once it settles.
 */
export const sessionStreamEndpoints = {
    session: defineWsEndpoint({
        handshake: {
            params: SessionPathParamsSchema,
            querystring: SessionTranscriptQuerySchema,
        },
        messages: SessionMessageSchema,
        path: "/ws/sessions/:id",
    }),
};
