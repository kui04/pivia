import type { FastifyReply, FastifyRequest } from "fastify";

import { sendUpgradeError } from "./errors.ts";

/** Fastify `onRequest` hook that handles cross-origin headers and CORS preflight requests. */
export type CorsHook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** Configuration for {@link createCorsHook}. */
export interface CorsOptions {
    /**
     * Exact origins permitted to access the server cross-origin.
     *
     * When omitted, every origin is permitted with `Access-Control-Allow-Origin: *` and without
     * `Access-Control-Allow-Credentials`, so cross-origin clients authenticate via bearer tokens.
     */
    readonly allowedOrigins?: readonly string[] | undefined;
}

const ALLOWED_HEADERS = "Authorization, Content-Type";
const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const EXPOSED_HEADERS = "Retry-After";
const PREFLIGHT_MAX_AGE_SECONDS = "86400";

/**
 * Build an `onRequest` hook that answers CORS and Private Network Access preflights.
 *
 * Registered ahead of the auth gate so `OPTIONS` preflight requests succeed with `204` instead of
 * failing with `401` before the browser sends the actual credentialed request.
 */
export function createCorsHook(options: CorsOptions = {}): CorsHook {
    const allowedOrigins = options.allowedOrigins === undefined ? null : new Set(options.allowedOrigins);

    return async (request, reply) => {
        const origin = request.headers.origin;
        if (origin === undefined || origin.length === 0) {
            return;
        }

        const isPreflight =
            request.method === "OPTIONS" && request.headers["access-control-request-method"] !== undefined;

        if (allowedOrigins !== null && !allowedOrigins.has(origin)) {
            // Browsers do not enforce CORS headers on WebSockets, so reject disallowed upgrade
            // origins explicitly at the server before the upgrade completes.
            const upgradeSocket = request.headers.upgrade?.toLowerCase() === "websocket" ? request.raw.socket : null;
            if (upgradeSocket !== null) {
                reply.raw.once("finish", () => {
                    upgradeSocket.destroy();
                });
                sendUpgradeError(reply, 403, "Origin not allowed.");
                return;
            }
            if (isPreflight) {
                reply.code(204).send();
            }
            return;
        }

        if (allowedOrigins === null) {
            reply.header("Access-Control-Allow-Origin", "*");
        } else {
            reply.header("Access-Control-Allow-Origin", origin);
            reply.header("Vary", "Origin");
        }
        reply.header("Access-Control-Expose-Headers", EXPOSED_HEADERS);

        if (!isPreflight) {
            return;
        }

        reply.header("Access-Control-Allow-Methods", ALLOWED_METHODS);
        reply.header("Access-Control-Allow-Headers", ALLOWED_HEADERS);
        reply.header("Access-Control-Max-Age", PREFLIGHT_MAX_AGE_SECONDS);
        // Chrome sends `Access-Control-Request-Private-Network: true` when an HTTPS origin such as
        // GitHub Pages connects to `localhost` or a private IP.
        if (request.headers["access-control-request-private-network"] === "true") {
            reply.header("Access-Control-Allow-Private-Network", "true");
        }
        reply.code(204).send();
    };
}
