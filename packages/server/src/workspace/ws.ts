import { WS_ENDPOINTS } from "@pivia/protocol";

import type { ServerApp } from "../app.ts";
import type { SessionCatalog } from "./catalog.ts";

import { createHeartbeat, DEFAULT_WS_HEARTBEAT_INTERVAL_MS } from "../ws/heartbeat.ts";
import { createSender } from "../ws/socket.ts";

/**
 * Register `/ws/workspace`.
 *
 * The catalog sends the snapshot as the first message of every attachment and forwards live
 * changes afterwards, so this route only relays messages and detaches when the client goes away.
 *
 * Authentication is not repeated here: the upgrade request runs the shared `onRequest` gate before
 * the socket opens.
 *
 * The route lives inside its own plugin because `@fastify/websocket` installs the `onRoute` hook
 * that recognizes `websocket: true` only when the plugin loads. A route added synchronously on the
 * root instance after `register()` is queued before that hook exists, so Fastify would call the
 * handler with `(request, reply)` instead of the socket.
 */
export function registerWorkspaceSocket(app: ServerApp, catalog: SessionCatalog): void {
    app.register((instance, _options, done) => {
        // A socket that stopped answering keeps its catalog attachment counted and receives frames
        // nobody reads, so a missed ping terminates it.
        const heartbeat = createHeartbeat({
            intervalMs: DEFAULT_WS_HEARTBEAT_INTERVAL_MS,
            onError: (error) => {
                instance.log.warn({ err: error }, "failed to ping a catalog socket");
            },
            onStale: () => {
                instance.log.debug("dropped a catalog socket that stopped answering");
            },
        });
        instance.addHook("onClose", () => {
            heartbeat.dispose();
        });

        instance.get(WS_ENDPOINTS.workspace.path, { websocket: true }, (socket, request) => {
            const detach = catalog.attach(
                createSender(socket, (bufferedBytes) => {
                    request.log.warn({ bufferedBytes }, "closing a slow catalog socket");
                }),
            );
            heartbeat.track(socket);
            socket.on("pong", () => {
                heartbeat.markAlive(socket);
            });
            socket.on("close", () => {
                heartbeat.untrack(socket);
                detach();
            });
            socket.on("error", () => {
                detach();
            });
        });
        done();
    });
}
