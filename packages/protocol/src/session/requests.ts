import { type Static, Type } from "typebox";

import { WsRequestIdSchema } from "../ws/base.ts";
import { SessionCommandResponseSchema, SessionCommandSchema, SessionUiResponseSchema } from "./commands.ts";
import { SessionIdSchema } from "./ids.ts";
import { SessionSnapshotSchema } from "./stream.ts";
import { SessionEntriesVersionSchema, SessionEntryIdSchema } from "./transcript.ts";

/**
 * One session request a client may send on the multiplexed `/ws` socket.
 *
 * Every request carries `requestId` so the server matches either a typed result from
 * {@link SessionResponseMessageSchema} or a `ws:error` back to that call.
 */
export const SessionRequestMessageSchema = Type.Union([
    Type.Object(
        {
            /** Echo of the `entriesVersion` that carried the client's cached entries. */
            entriesVersion: Type.Optional(SessionEntriesVersionSchema),
            requestId: WsRequestIdSchema,
            sessionId: SessionIdSchema,
            /** Resume after this entry id; an unknown id yields a full transcript. */
            since: Type.Optional(SessionEntryIdSchema),
            type: Type.Literal("session:attach"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            command: SessionCommandSchema,
            requestId: WsRequestIdSchema,
            sessionId: SessionIdSchema,
            type: Type.Literal("session:command"),
        },
        { additionalProperties: false },
    ),
    // ! Starts a live runtime on /ws: detach unused drafts (empty sessions do not persist).
    Type.Object(
        {
            /** Absolute directory the session runs in; it must exist. */
            cwd: Type.String({ minLength: 1 }),
            requestId: WsRequestIdSchema,
            type: Type.Literal("session:create"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            sessionId: SessionIdSchema,
            type: Type.Literal("session:detach"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            response: SessionUiResponseSchema,
            sessionId: SessionIdSchema,
            type: Type.Literal("session:ui-response"),
        },
        { additionalProperties: false },
    ),
]);

/** One session request a client may send on `/ws`. */
export type SessionRequestMessage = Static<typeof SessionRequestMessageSchema>;

/** One successful reply to a {@link SessionRequestMessage}. */
export const SessionResponseMessageSchema = Type.Union([
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            snapshot: SessionSnapshotSchema,
            type: Type.Literal("session:attached"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            result: SessionCommandResponseSchema,
            sessionId: SessionIdSchema,
            type: Type.Literal("session:command-result"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            snapshot: SessionSnapshotSchema,
            type: Type.Literal("session:created"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            sessionId: SessionIdSchema,
            type: Type.Literal("session:detached"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            requestId: WsRequestIdSchema,
            sessionId: SessionIdSchema,
            type: Type.Literal("session:ui-response-result"),
        },
        { additionalProperties: false },
    ),
]);

/** One successful reply to a {@link SessionRequestMessage}. */
export type SessionResponseMessage = Static<typeof SessionResponseMessageSchema>;
