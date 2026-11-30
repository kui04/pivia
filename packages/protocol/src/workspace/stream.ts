import { type Static, Type } from "typebox";

import { HeartbeatMessageSchema } from "../heartbeat.ts";
import { SessionIdSchema } from "../session/ids.ts";
import { SessionSummarySchema } from "./summary.ts";

/** Full session catalog, sent on connect and whenever the server rebuilds its view. */
export const CatalogSnapshotSchema = Type.Object(
    {
        sessions: Type.Array(SessionSummarySchema),
        /** Server time when the snapshot was built, in Unix epoch milliseconds. */
        updatedAtMs: Type.Number(),
    },
    { additionalProperties: false },
);

/** Full session catalog, sent on connect and whenever the server rebuilds its view. */
export type CatalogSnapshot = Static<typeof CatalogSnapshotSchema>;

/**
 * One message of the live session catalog stream.
 *
 * The server sends one `catalog:snapshot` after the upgrade, then one `catalog:upsert` per created
 * or changed session and one `catalog:remove` per deleted one. A reconnect starts with a fresh
 * snapshot, so the stream needs no replay buffer or sequence numbers.
 *
 * A row travels whole: `catalog:upsert` repeats every summary field, so the client replaces the
 * row instead of merging a patch. A summary is small enough that patches would only add a second
 * place for the reducer to go wrong.
 *
 * A catalog that nobody touches sends nothing, so the server also sends a `heartbeat` every
 * interval; a client that receives nothing reconnects for a fresh snapshot.
 */
export const CatalogMessageSchema = Type.Union([
    Type.Object(
        {
            snapshot: CatalogSnapshotSchema,
            type: Type.Literal("catalog:snapshot"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            session: SessionSummarySchema,
            type: Type.Literal("catalog:upsert"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            id: SessionIdSchema,
            type: Type.Literal("catalog:remove"),
        },
        { additionalProperties: false },
    ),
    HeartbeatMessageSchema,
]);

/** One message of the live session catalog stream. */
export type CatalogMessage = Static<typeof CatalogMessageSchema>;

/**
 * One message a client may send on the catalog stream.
 *
 * The stream carries no requests, so a client only reports that it is still connected.
 */
export const CatalogClientMessageSchema = Type.Union([HeartbeatMessageSchema]);

/** One message a client may send on the catalog stream. */
export type CatalogClientMessage = Static<typeof CatalogClientMessageSchema>;
