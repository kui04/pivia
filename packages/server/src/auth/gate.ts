import type { FastifyReply, FastifyRequest } from "fastify";

import { HTTP_ENDPOINTS } from "@pivia/protocol";

import type { AuthService } from "./service.ts";

import { sendApiError, sendUpgradeError } from "../http/errors.ts";
import { readRequestSessionToken } from "./token.ts";

/**
 * Fastify `onRequest` hook that answers 401 unless the request carries a valid session token.
 *
 * The hook is `async` on purpose: Fastify 5 continues a lifecycle hook only when it returns a
 * promise or calls `done`, so a plain synchronous hook with two parameters stalls the request.
 */
export type AuthHook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/**
 * Method-and-path pairs that stay reachable without a session.
 *
 * Derived from the protocol table so a route marked `public` cannot drift from the gate, and a
 * route that is absent from the table stays protected: the gate fails closed.
 */
export const PUBLIC_HTTP_ROUTES: ReadonlySet<string> = new Set(
    Object.values(HTTP_ENDPOINTS)
        .filter((endpoint) => endpoint.public)
        .map((endpoint) => `${endpoint.method} ${endpoint.path}`),
);

/**
 * Build the gate that protects every non-public route.
 *
 * It runs on `onRequest`, before the body is parsed, so an unauthenticated client learns nothing
 * about a route's schema.
 */
export function createAuthHook(auth: AuthService): AuthHook {
    return async (request, reply) => {
        // A request that matched no route has no pattern, so it stays protected and cannot reveal
        // whether an API path exists.
        const routeUrl = request.routeOptions.url;
        if (!auth.required || (routeUrl !== undefined && PUBLIC_HTTP_ROUTES.has(`${request.method} ${routeUrl}`))) {
            return;
        }
        if (auth.isSessionValid(readRequestSessionToken(request.headers))) {
            return;
        }
        // A refused upgrade needs its raw socket destroyed, or the client keeps the abandoned
        // connection open and shutdown waits for it. `@fastify/websocket` does that from its
        // `onResponse` hook, but only for requests whose `request.ws` its own `onRequest` hook set;
        // this gate answers before that hook runs.
        const upgradeSocket = request.headers.upgrade?.toLowerCase() === "websocket" ? request.raw.socket : null;
        if (upgradeSocket !== null) {
            reply.raw.once("finish", () => {
                upgradeSocket.destroy();
            });
            sendUpgradeError(reply, 401, "Authentication required.");
            return;
        }
        sendApiError(reply, 401, "Authentication required.");
    };
}
