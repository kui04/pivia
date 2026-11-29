import type { SessionInfo } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

import { type SessionId, SessionIdSchema } from "../session/ids.ts";

/**
 * Wire projection of the SDK `SessionInfo` row.
 *
 * Every field type is an SDK lookup, so a change to `SessionInfo` fails here instead of drifting.
 * The shape cannot be inferred wholesale: the wire drops the host paths and the aggregate message
 * text, turns the SDK `created` date into epoch milliseconds, and turns the optional name into
 * `null`.
 */
type SessionSummaryInfo = {
    readonly createdAtMs: ReturnType<SessionInfo["created"]["getTime"]>;
    readonly cwd: SessionInfo["cwd"];
    readonly firstMessage: SessionInfo["firstMessage"];
    readonly name: NonNullable<SessionInfo["name"]> | null;
};

/**
 * Lifecycle state of one session runtime.
 *
 * This is a server-side projection, not an SDK type: the SDK exposes `isStreaming` and
 * `isCompacting` separately and has no single lifecycle value.
 */
export const SessionRuntimeStateSchema = Type.Union([
    Type.Literal("starting"),
    Type.Literal("idle"),
    Type.Literal("streaming"),
    Type.Literal("compacting"),
    Type.Literal("closing"),
]);

/** Lifecycle state of one session runtime. */
export type SessionRuntimeState = Static<typeof SessionRuntimeStateSchema>;

/**
 * Wire schema of one session summary.
 *
 * `createdAtMs` is a finite Unix epoch millisecond. Live sessions override the disk fields with
 * in-memory state, including sessions whose file has not been written yet.
 */
export const SessionSummarySchema = Type.Object(
    {
        /** Attached WebSocket clients; zero while a detached runtime finishes a run in the background. */
        attachedClients: Type.Integer({ minimum: 0 }),
        createdAtMs: Type.Number(),
        /** Working directory the session was started in. */
        cwd: Type.String(),
        /** First user message, used as the list entry preview. */
        firstMessage: Type.String(),
        id: SessionIdSchema,
        /** Latest display name set by the user, or `null` when the session has no name. */
        name: Type.Union([Type.String(), Type.Null()]),
        runtimeState: SessionRuntimeStateSchema,
    },
    { additionalProperties: false },
);

/**
 * Summary of one session, merged from disk discovery and any live runtime.
 *
 * Every `SessionInfo`-derived field lives on {@link SessionSummaryInfo}; this type adds the id
 * and the server-owned runtime fields.
 */
export type SessionSummary = {
    readonly attachedClients: number;
    readonly id: SessionId;
    readonly runtimeState: SessionRuntimeState;
} & SessionSummaryInfo;
