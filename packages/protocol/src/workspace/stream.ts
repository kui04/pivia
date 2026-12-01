import { type Static, Type } from "typebox";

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

export type CatalogSnapshot = Static<typeof CatalogSnapshotSchema>;

/**
 * One message of the live session catalog stream on `/ws`.
 *
 * The server sends one snapshot after the upgrade, then one `catalog:upsert` per created or changed
 * session and one `catalog:remove` per deleted one. A reconnect starts with a fresh snapshot, so the
 * stream needs no replay buffer or sequence numbers.
 *
 * A row travels whole: `catalog:upsert` repeats every summary field, so the client replaces the row
 * instead of merging a patch.
 */
export const CatalogStreamMessageSchema = Type.Union([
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
]);

/** One message of the live session catalog stream. */
export type CatalogStreamMessage = Static<typeof CatalogStreamMessageSchema>;
