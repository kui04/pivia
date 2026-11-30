import { defineWsEndpoint } from "../endpoint.ts";
import { CatalogClientMessageSchema, CatalogMessageSchema } from "./stream.ts";

/**
 * Live session catalog.
 *
 * The server sends one `catalog:snapshot` after the upgrade, then one `catalog:upsert` per changed
 * session and one `catalog:remove` per deleted one.
 */
export const workspaceEndpoints = {
    workspace: defineWsEndpoint({
        clientMessages: CatalogClientMessageSchema,
        handshake: {},
        messages: CatalogMessageSchema,
        path: "/ws/workspace",
    }),
};
