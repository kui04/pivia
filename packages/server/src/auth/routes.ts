import {
    authHttpEndpoints,
    type AuthLoginResponse,
    type AuthLogoutResponse,
    type AuthStatusResponse,
} from "@pivia/protocol";

import type { ServerApp } from "../http/app.ts";
import type { AuthService } from "./service.ts";

import { sendApiError } from "../http/errors.ts";
import { readRequestSessionToken } from "./token.ts";

/** Options for {@link registerAuthRoutes}. */
export interface AuthRoutesOptions {
    readonly auth: AuthService;
}

/**
 * Register the auth endpoints.
 *
 * All three stay public so the login gate is reachable before a session exists. The status route
 * reports whether the supplied bearer token is valid so the client can choose between the login
 * screen and the app.
 *
 * Handler return types are annotated because a bare object literal would widen `authenticated` to
 * `boolean` and stop matching the protocol's literal schemas.
 */
export function registerAuthRoutes(app: ServerApp, options: AuthRoutesOptions): void {
    const { auth } = options;
    app.get(
        authHttpEndpoints.authStatus.path,
        { schema: authHttpEndpoints.authStatus.schema },
        (request): AuthStatusResponse => {
            return {
                authenticated: !auth.required || auth.isSessionValid(readRequestSessionToken(request.headers)),
                authRequired: auth.required,
            };
        },
    );

    app.post(
        authHttpEndpoints.authLogin.path,
        { schema: authHttpEndpoints.authLogin.schema },
        (request, reply): AuthLoginResponse | undefined => {
            const result = auth.login(request.body.password, request.ip);

            switch (result.kind) {
                case "accepted":
                    request.log.debug({ ip: request.ip }, "login accepted");
                    return { authenticated: true, token: result.token };
                case "invalid-credentials":
                    request.log.warn({ ip: request.ip }, "login rejected");
                    sendApiError(reply, 401, "Invalid password.");
                    return undefined;
                case "rate-limited":
                    request.log.warn(
                        { ip: request.ip, retryAfterSeconds: result.retryAfterSeconds },
                        "login rate limited",
                    );
                    reply.header("Retry-After", String(result.retryAfterSeconds));
                    sendApiError(reply, 429, "Too many login attempts.");
                    return undefined;
            }
        },
    );

    app.post(
        authHttpEndpoints.authLogout.path,
        { schema: authHttpEndpoints.authLogout.schema },
        (request): AuthLogoutResponse => {
            auth.logout(readRequestSessionToken(request.headers));
            return { authenticated: false };
        },
    );
}
