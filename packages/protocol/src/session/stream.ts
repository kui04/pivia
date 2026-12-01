import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

import { HeartbeatMessageSchema } from "../heartbeat.ts";
import { SessionIdSchema } from "./ids.ts";
import { SessionStateSchema } from "./state.ts";
import { SessionTranscriptSchema } from "./transcript.ts";
import { SessionUiDialogRequestSchema, SessionUiRequestSchema, SessionUiStateSchema } from "./ui.ts";

/**
 * Assistant message that is still streaming, carried verbatim from the Pi SDK.
 *
 * Pi emits `message_start` and `message_end` back to back for user, tool-result, and custom
 * messages, and each of them reaches `session:transcript` immediately. Only an assistant reply
 * stays open between its stream start and its `message_end`, and its content blocks already cover
 * streamed text, thinking, and tool-call arguments. Tool execution progress is not a message and
 * travels as a `session:event`.
 */
export const SessionLiveMessageSchema = Type.Unsafe<AssistantMessage>({});

/**
 * One session event, carried verbatim from the Pi SDK JSON event shape.
 *
 * The four event types that another message already carries are excluded, so the server cannot
 * send the same change twice:
 *
 * - `entry_appended` reaches the client as `session:transcript`
 * - `queue_update` and `thinking_level_changed` reach it as `session:state`
 * - `session_info_changed` reaches it as the catalog row on `/ws/workspace`
 *
 * The server must map them; it cannot forward them raw.
 */
export type SessionEvent = Exclude<
    JsonAgentSessionEvent,
    { type: "entry_appended" | "queue_update" | "session_info_changed" | "thinking_level_changed" }
>;

/** One session event, carried verbatim from the Pi SDK JSON event shape. */
export const SessionEventSchema = Type.Unsafe<SessionEvent>({});

/** Extension failure reported to clients without its stack. */
export const SessionExtensionErrorSchema = Type.Object(
    {
        error: Type.String(),
        event: Type.String(),
        extensionPath: Type.String(),
    },
    { additionalProperties: false },
);

/** Extension failure reported to clients without its stack. */
export type SessionExtensionError = Static<typeof SessionExtensionErrorSchema>;

/** Everything a connected client needs to render the session body. */
export const SessionSnapshotSchema = Type.Object(
    {
        /** Partial assistant reply of a run that is still streaming, or `null` when idle. */
        liveMessage: Type.Union([SessionLiveMessageSchema, Type.Null()]),
        /** Extension dialogs that still wait for an answer. */
        pendingUiRequests: Type.Array(SessionUiDialogRequestSchema),
        /**
         * Session this socket currently shows.
         *
         * The socket that creates a session learns the id here, and an extension that replaces the
         * session changes it; a client compares it with its own route and follows.
         */
        sessionId: SessionIdSchema,
        state: SessionStateSchema,
        transcript: SessionTranscriptSchema,
        /** Extension chrome needed by a late client; the same changes also arrive as `ui-request`. */
        ui: SessionUiStateSchema,
    },
    { additionalProperties: false },
);

/** Everything a connected client needs to render the session body. */
export type SessionSnapshot = Static<typeof SessionSnapshotSchema>;

/**
 * One message of the session stream.
 *
 * The server routes Pi session activity to these messages:
 *
 * | Pi event or action                     | Message                   |
 * | -------------------------------------- | ------------------------- |
 * | `entry_appended`, branch navigation    | `session:transcript`      |
 * | streaming, queues, thinking, model     | `session:state`           |
 * | run, message, tool, turn, retry events | `session:event`           |
 * | extension UI request                   | `session:ui-request`      |
 * | answered or cancelled extension dialog | `session:ui-resolved`     |
 * | extension failure                      | `session:extension-error` |
 * | extension replaced the session         | `session:replaced`        |
 * | the socket cannot continue             | `session:error`           |
 *
 * The session row itself, including its name and runtime state, belongs to `/ws/workspace`; this
 * stream repeats only the id it currently shows, because a replacement changes it.
 *
 * One Pi event can need two messages. `agent_end`, for example, clears `isStreaming` in
 * `session:state` and also reaches the client as a `session:event`.
 *
 * A live `session:transcript` normally has `mode: "appended"`; an inline slice with no entries
 * means only `leafId` moved. `mode: "full"` still lets the server replace the transcript when it
 * cannot honour the client cursor, which is the pair of `entriesVersion` and the last entry id.
 * A slice over the inline byte limit arrives with `entries.mode: "fetch"`, and the client reads it
 * from the transcript endpoint.
 *
 * A `session:snapshot` is not limited to the first message of a connection: a client that falls so
 * far behind that the server drops its queue receives one instead of the dropped messages. A client
 * therefore applies every snapshot the same way, with the state and UI fields replacing what it
 * holds and the transcript following its own `mode`.
 *
 * A session that nobody is touching sends nothing, so the server also sends a `heartbeat` every
 * interval; a client that receives nothing treats the socket as gone and reconnects with its cursor.
 */
export const SessionMessageSchema = Type.Union([
    Type.Object(
        {
            snapshot: SessionSnapshotSchema,
            type: Type.Literal("session:snapshot"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            /** Session the runtime now holds; the client moves to this id and waits for a snapshot. */
            sessionId: SessionIdSchema,
            type: Type.Literal("session:replaced"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            transcript: SessionTranscriptSchema,
            type: Type.Literal("session:transcript"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            state: SessionStateSchema,
            type: Type.Literal("session:state"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            event: SessionEventSchema,
            type: Type.Literal("session:event"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            request: SessionUiRequestSchema,
            type: Type.Literal("session:ui-request"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            /** Id of the extension UI request that no longer waits for an answer. */
            id: Type.String({ minLength: 1 }),
            type: Type.Literal("session:ui-resolved"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            error: SessionExtensionErrorSchema,
            type: Type.Literal("session:extension-error"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            /** Human-readable failure; the server closes the socket right after this message. */
            message: Type.String(),
            type: Type.Literal("session:error"),
        },
        { additionalProperties: false },
    ),
    HeartbeatMessageSchema,
]);

/** One message of the session stream. */
export type SessionMessage = Static<typeof SessionMessageSchema>;

/**
 * One message a client may send on a session stream.
 *
 * The socket carries no commands, so a client only reports that it is still connected.
 */
export const SessionClientMessageSchema = Type.Union([HeartbeatMessageSchema]);

/** One message a client may send on a session stream. */
export type SessionClientMessage = Static<typeof SessionClientMessageSchema>;
