import type { CatalogMessage } from "@pivia/protocol";

import { WS_ENDPOINTS, WS_HEARTBEAT_RELEASE_TIMEOUT_MS } from "@pivia/protocol";

import type { ServerApp } from "../app.ts";
import type { SessionCatalog } from "./catalog.ts";
import type { CatalogRow } from "./pending.ts";

import { createHeartbeat } from "../ws/heartbeat.ts";
import { OutboundQueue } from "../ws/queue.ts";
import { createSender } from "../ws/socket.ts";
import { CatalogPending } from "./pending.ts";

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
 *
 * `heartbeatIntervalMs` is passed in so a test can shorten it.
 */
export function registerWorkspaceSocket(app: ServerApp, catalog: SessionCatalog, heartbeatIntervalMs: number): void {
    app.register((instance, _options, done) => {
        // A socket that stopped answering keeps its catalog attachment counted and receives frames
        // nobody reads, so a silent socket is terminated.
        const heartbeat = createHeartbeat({
            intervalMs: heartbeatIntervalMs,
            onError: (error) => {
                instance.log.warn({ err: error }, "failed to keep a catalog socket alive");
            },
            onStale: () => {
                instance.log.debug("dropped a catalog socket that stopped answering");
            },
            timeoutMs: WS_HEARTBEAT_RELEASE_TIMEOUT_MS,
        });
        instance.addHook("onClose", () => {
            heartbeat.dispose();
        });

        instance.get(WS_ENDPOINTS.workspace.path, { websocket: true }, (socket, request) => {
            const sender = createSender<CatalogMessage>(socket, (bufferedBytes) => {
                request.log.warn({ bufferedBytes }, "closing a slow catalog socket");
            });
            // A row carries the whole summary and one row per session is enough, so this stream can
            // never fall behind: no queue size limit and no replacement snapshot are configured.
            const queue = new OutboundQueue<CatalogRow>({
                channel: sender,
                onError: (error) => {
                    request.log.warn({ err: error }, "failed to write a catalog message");
                },
                pending: new CatalogPending(),
            });
            const detach = catalog.attach((message) => {
                if (message.type === "catalog:snapshot") {
                    // The first message of every attachment: nothing precedes it, and a socket that
                    // just opened has no backlog, so it never waits behind a queue.
                    sender.send(message);
                    return;
                }
                queue.push(message);
            });
            heartbeat.track(socket, () => {
                sender.send({ type: "heartbeat" });
            });
            // Any inbound frame proves that the client is still there; this route reads no payload.
            socket.on("message", () => {
                heartbeat.markAlive(socket);
            });
            socket.on("close", () => {
                heartbeat.untrack(socket);
                queue.dispose();
                detach();
            });
            socket.on("error", () => {
                queue.dispose();
                detach();
            });
        });
        done();
    });
}
