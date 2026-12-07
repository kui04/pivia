import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";

import websocket from "@fastify/websocket";
import {
    type HealthResponse,
    type HostId,
    HTTP_ENDPOINTS,
    WS_HEARTBEAT_INTERVAL_MS,
    WS_SUBPROTOCOL,
} from "@pivia/protocol";
import Fastify, { type FastifyBaseLogger, type FastifyError } from "fastify";
import { randomUUID } from "node:crypto";

import type { AuthService } from "./auth/service.ts";
import type { FileWatcher } from "./fs/watcher.ts";
import type { ServerApp } from "./http/app.ts";
import type { SessionRegistry } from "./session/registry.ts";
import type { SessionCatalog } from "./workspace/catalog.ts";

import { createAuthHook } from "./auth/gate.ts";
import { registerAuthRoutes } from "./auth/routes.ts";
import { registerFsRoutes } from "./fs/routes.ts";
import { createCorsHook } from "./http/cors.ts";
import { sendApiError } from "./http/errors.ts";
import { createLogger } from "./logger.ts";
import { registerSessionRoutes } from "./session/routes.ts";
import { attachSessionChannel } from "./session/ws.ts";
import { attachWorkspaceChannel } from "./workspace/ws.ts";
import { registerWsRoute } from "./ws/route.ts";

export type { ServerApp } from "./http/app.ts";

/**
 * Largest frame a client may send.
 *
 * Prompts and queued follow-up messages travel over `/ws` and may carry base64 images, where one
 * screenshot is easily a few megabytes.
 */
const MAX_WS_PAYLOAD_BYTES = 32 * 1024 * 1024;

/** Options for {@link buildApp}. */
export interface BuildAppOptions {
    /** Authentication rules applied to every non-public route. */
    readonly auth: AuthService;
    /** Session catalog streamed over `/ws`. */
    readonly catalog: SessionCatalog;
    /** Exact origins allowed for CORS; defaults to `*` when omitted. */
    readonly corsOrigins?: readonly string[] | undefined;
    /** Heartbeat interval in milliseconds; defaults to the interval the protocol shares. */
    readonly heartbeatIntervalMs?: number | undefined;
    /** Unique host identifier reported by `GET /api/health`; defaults to a random UUID when omitted. */
    readonly hostId?: HostId | undefined;
    /** Pre-configured logger; defaults to a Pino logger that writes to `stderr`. */
    readonly logger?: FastifyBaseLogger | undefined;
    /** Hosted session runtimes; released when the application closes. */
    readonly registry: SessionRegistry;
    /** Directory the directory picker starts in; defaults to the server working directory. */
    readonly rootDir?: string | undefined;
    /** Application version reported by `GET /api/health`; defaults to `"0.0.0"`. */
    readonly version?: string | undefined;
    /** Shared file watcher owned by the caller; closed with the application. */
    readonly watcher?: FileWatcher | undefined;
}

/**
 * Build and configure the application without binding a network port.
 *
 * The error and not-found handlers are installed before any route, so every failure answers with
 * the standard error envelope.
 */
export function buildApp(options: BuildAppOptions): ServerApp {
    const hostId = options.hostId ?? randomUUID();
    const version = options.version ?? "0.0.0";

    const app = Fastify({
        ajv: {
            customOptions: {
                // Reject unknown JSON properties instead of stripping them, so a typo fails the
                // request and the protocol's closed schemas stay truthful.
                removeAdditional: false,
            },
        },
        loggerInstance: options.logger ?? createLogger(),
        // Trust loopback reverse proxies (for example `tailscale serve`) so `request.protocol` and
        // `request.ip` describe the real client instead of the proxy.
        trustProxy: "loopback",
    }).withTypeProvider<TypeBoxTypeProvider>();

    app.setNotFoundHandler((_request, reply) => sendApiError(reply, 404, "Not found."));

    app.setErrorHandler((error: FastifyError, request, reply) => {
        if (error.validation !== undefined) {
            return sendApiError(reply, 400, error.message);
        }
        // Forward the framework's own client-error status (`415` unsupported media type, `413`
        // payload too large, ...) instead of flattening every client mistake into 400.
        if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
            return sendApiError(reply, error.statusCode, "Invalid request.");
        }
        request.log.error({ err: error }, "unhandled request error");
        return sendApiError(reply, 500, "Internal server error.");
    });

    app.addHook("onRequest", createCorsHook({ allowedOrigins: options.corsOrigins }));
    app.addHook("onRequest", createAuthHook(options.auth));

    // `perMessageDeflate` stays off: catalog and session messages are small and frequent, and
    // per-message zlib state fragments the heap under sustained use.
    app.register(websocket, {
        options: {
            // Select `pivia.v1` explicitly so token-bearing subprotocols are never echoed back.
            handleProtocols: (protocols) => (protocols.has(WS_SUBPROTOCOL) ? WS_SUBPROTOCOL : false),
            maxPayload: MAX_WS_PAYLOAD_BYTES,
            perMessageDeflate: false,
        },
    });

    app.addHook("onClose", async () => {
        // Release every runtime first: a release publishes the last facts of its session row.
        await options.registry.dispose();
        options.catalog.dispose();
        await options.watcher?.dispose();
    });

    app.get(HTTP_ENDPOINTS.health.path, { schema: HTTP_ENDPOINTS.health.schema }, (): HealthResponse => {
        return { hostId, status: "ok", version };
    });

    registerAuthRoutes(app, { auth: options.auth });
    registerFsRoutes(app, { rootDir: options.rootDir });
    registerSessionRoutes(app, { registry: options.registry });
    // The client socket runs a heartbeat timer, so it reads the interval from one place.
    const heartbeatIntervalMs = options.heartbeatIntervalMs ?? WS_HEARTBEAT_INTERVAL_MS;
    registerWsRoute(app, {
        connect: (context) => {
            const workspace = attachWorkspaceChannel(context, options.catalog);
            const session = attachSessionChannel(context, options.registry);
            return {
                dispose: () => {
                    workspace.dispose();
                    session.dispose();
                },
                handlers: {
                    ...session.handlers,
                },
            };
        },
        heartbeatIntervalMs,
    });

    return app;
}
