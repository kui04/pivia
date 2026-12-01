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
 * Only an assistant reply stays open between `message_start` and `message_end`, and its content
 * blocks already cover streamed text, thinking, and tool-call arguments.
 */
export const SessionLiveMessageSchema = Type.Unsafe<AssistantMessage>({});

/**
 * One session event, carried verbatim from the Pi SDK JSON event shape.
 *
 * The four event types that another message already carries are excluded, so the server cannot send
 * the same change twice: `entry_appended` (transcript), `queue_update` and
 * `thinking_level_changed` (state), and `session_info_changed` (catalog row). The server must map
 * them; it cannot forward them raw.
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

export type SessionExtensionError = Static<typeof SessionExtensionErrorSchema>;

/** Everything a connected client needs to render the session body. */
export const SessionSnapshotSchema = Type.Object(
    {
        /** Partial assistant reply of a run that is still streaming, or `null` when idle. */
        liveMessage: Type.Union([SessionLiveMessageSchema, Type.Null()]),
        /** Extension dialogs that still wait for an answer. */
        pendingUiRequests: Type.Array(SessionUiDialogRequestSchema),
        /** Session this socket currently shows; a client follows it when an extension replaces the session. */
        sessionId: SessionIdSchema,
        state: SessionStateSchema,
        transcript: SessionTranscriptSchema,
        /** Extension chrome needed by a late client; the same changes also arrive as `ui-request`. */
        ui: SessionUiStateSchema,
    },
    { additionalProperties: false },
);

export type SessionSnapshot = Static<typeof SessionSnapshotSchema>;

/**
 * One message of the session stream.
 *
 * The session row, with its name and runtime state, belongs to `/ws/workspace`; this stream repeats
 * only the id it shows. One Pi event can need two messages: `agent_end` clears `isStreaming` in
 * `session:state` and also reaches the client as a `session:event`.
 *
 * A `session:snapshot` is not limited to the first message of a connection: a client that fell so
 * far behind that the server dropped its queue receives one instead. A client therefore applies
 * every snapshot the same way, with the state and UI fields replacing what it holds and the
 * transcript following its own `mode`.
 *
 * A quiet session sends nothing, so the server beats every interval; a client that receives nothing
 * treats the socket as gone and reconnects with its cursor.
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

/** One message a client may send on a session stream: it reports that it is still connected. */
export const SessionClientMessageSchema = Type.Union([HeartbeatMessageSchema]);

/** One message a client may send on a session stream. */
export type SessionClientMessage = Static<typeof SessionClientMessageSchema>;
