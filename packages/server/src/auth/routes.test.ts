import type { LightMyRequestResponse } from "fastify";

import { HTTP_ENDPOINTS } from "@pivia/protocol";
import { afterEach, describe, expect, it } from "vitest";

import type { ServerApp } from "../http/app.ts";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { createTestCatalog } from "../testing/catalog.ts";
import { createTestRegistry } from "../testing/registry.ts";
import { SESSION_COOKIE_NAME } from "./cookie.ts";
import { AuthService, DEFAULT_MAX_FAILURES } from "./service.ts";

const PASSWORD = "startup-password";
// A route of this test only: every path the protocol declares is registered by the application.
const PROTECTED_PATH = "/api/test/protected";
const PROTECTED_URL = PROTECTED_PATH;

const silentLogger = createLogger({ level: "silent" });

function sessionTokenOf(response: LightMyRequestResponse): string {
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookieOf(response));
    if (match?.[1] === undefined) {
        throw new Error("Expected the response to issue a session cookie.");
    }
    return match[1];
}

function setCookieOf(response: LightMyRequestResponse): string {
    const header = response.headers["set-cookie"];
    if (typeof header === "string") {
        return header;
    }
    if (Array.isArray(header) && typeof header[0] === "string") {
        return header[0];
    }
    throw new Error("Expected the response to carry a Set-Cookie header.");
}

describe("auth gate", () => {
    const apps: ServerApp[] = [];

    const makeApp = (auth: AuthService): ServerApp => {
        const app = buildApp({
            auth,
            catalog: createTestCatalog(),
            logger: silentLogger,
            registry: createTestRegistry(),
        });
        app.get(PROTECTED_PATH, () => ({ ok: true }));
        apps.push(app);
        return app;
    };

    const passwordAuth = (): AuthService => new AuthService({ kind: "password", password: PASSWORD });

    afterEach(async () => {
        for (const app of apps.splice(0)) {
            await app.close();
        }
    });

    it("rejects a protected route without a session", async () => {
        const response = await makeApp(passwordAuth()).inject({ method: "GET", url: PROTECTED_URL });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ message: "Authentication required." });
    });

    it("keeps the public routes reachable without a session", async () => {
        const app = makeApp(passwordAuth());

        const health = await app.inject({ method: "GET", url: HTTP_ENDPOINTS.health.path });
        expect(health.statusCode).toBe(200);

        const status = await app.inject({ method: "GET", url: HTTP_ENDPOINTS.authStatus.path });
        expect(status.statusCode).toBe(200);
        expect(status.json()).toEqual({ authenticated: false, authRequired: true });
    });

    it("rejects an unknown api path instead of leaking whether it exists", async () => {
        const response = await makeApp(passwordAuth()).inject({ method: "GET", url: "/api/does-not-exist" });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ message: "Authentication required." });
    });

    it("accepts the startup password and then serves a protected route", async () => {
        const app = makeApp(passwordAuth());

        const login = await app.inject({
            method: "POST",
            payload: { password: PASSWORD },
            url: HTTP_ENDPOINTS.authLogin.path,
        });
        expect(login.statusCode).toBe(200);
        expect(login.json()).toEqual({ authenticated: true });
        expect(setCookieOf(login)).toContain("HttpOnly");
        expect(setCookieOf(login)).toContain("SameSite=Strict");

        const token = sessionTokenOf(login);
        const protectedResponse = await app.inject({
            headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
            method: "GET",
            url: PROTECTED_URL,
        });
        expect(protectedResponse.statusCode).toBe(200);

        const status = await app.inject({
            headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
            method: "GET",
            url: HTTP_ENDPOINTS.authStatus.path,
        });
        expect(status.json()).toEqual({ authenticated: true, authRequired: true });
    });

    it("marks the session cookie Secure behind a trusted https proxy", async () => {
        const response = await makeApp(passwordAuth()).inject({
            headers: { "x-forwarded-proto": "https" },
            method: "POST",
            payload: { password: PASSWORD },
            url: HTTP_ENDPOINTS.authLogin.path,
        });

        expect(setCookieOf(response)).toContain("Secure");
    });

    it("rejects a wrong password", async () => {
        const response = await makeApp(passwordAuth()).inject({
            method: "POST",
            payload: { password: "wrong-password" },
            url: HTTP_ENDPOINTS.authLogin.path,
        });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ message: "Invalid password." });
    });

    it("rate limits repeated failures and reports the wait", async () => {
        const app = makeApp(passwordAuth());
        const login = () =>
            app.inject({ method: "POST", payload: { password: "wrong-password" }, url: HTTP_ENDPOINTS.authLogin.path });

        for (let attempt = 0; attempt < DEFAULT_MAX_FAILURES; attempt += 1) {
            expect((await login()).statusCode).toBe(401);
        }

        const blocked = await login();
        expect(blocked.statusCode).toBe(429);
        expect(blocked.json()).toEqual({ message: "Too many login attempts." });
        expect(blocked.headers["retry-after"]).toBeDefined();
    });

    it("revokes the session on logout", async () => {
        const app = makeApp(passwordAuth());
        const login = await app.inject({
            method: "POST",
            payload: { password: PASSWORD },
            url: HTTP_ENDPOINTS.authLogin.path,
        });
        const cookie = `${SESSION_COOKIE_NAME}=${sessionTokenOf(login)}`;

        const logout = await app.inject({ headers: { cookie }, method: "POST", url: HTTP_ENDPOINTS.authLogout.path });
        expect(logout.statusCode).toBe(200);
        expect(logout.json()).toEqual({ authenticated: false });
        expect(setCookieOf(logout)).toContain("Max-Age=0");

        const afterLogout = await app.inject({ headers: { cookie }, method: "GET", url: PROTECTED_URL });
        expect(afterLogout.statusCode).toBe(401);
    });

    it("serves every route when authentication is disabled", async () => {
        const app = makeApp(new AuthService({ kind: "disabled" }));

        const protectedResponse = await app.inject({ method: "GET", url: PROTECTED_URL });
        expect(protectedResponse.statusCode).toBe(200);

        const status = await app.inject({ method: "GET", url: HTTP_ENDPOINTS.authStatus.path });
        expect(status.json()).toEqual({ authenticated: true, authRequired: false });

        const login = await app.inject({
            method: "POST",
            payload: { password: "anything" },
            url: HTTP_ENDPOINTS.authLogin.path,
        });
        expect(login.statusCode).toBe(200);
    });
});
