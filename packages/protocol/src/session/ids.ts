import type { SessionInfo } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

/**
 * Session identifier, borrowed from the Pi SDK so a change to the SDK id type surfaces here.
 *
 * The schema pattern mirrors `assertValidSessionId` in the Pi session manager: non-empty, only
 * alphanumeric characters, `-`, `_`, and `.`, and the first and last character must be
 * alphanumeric. A validated id therefore cannot contain a path separator or `..`.
 */
export const SessionIdSchema = Type.String({
    pattern: "^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$",
});

/** Session identifier. */
export type SessionId = SessionInfo["id"];

/** Path parameters shared by every session route that carries `:id`. */
export const SessionPathParamsSchema = Type.Object(
    {
        id: SessionIdSchema,
    },
    { additionalProperties: false },
);

/** Path parameters shared by every session route that carries `:id`. */
export type SessionPathParams = Static<typeof SessionPathParamsSchema>;
