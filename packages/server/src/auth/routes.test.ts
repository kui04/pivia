import { HTTP_ENDPOINTS } from "@pivia/protocol";
import { afterEach, describe, expect, it } from "vitest";

import type { ServerApp } from "../http/app.ts";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { createTestCatalog } from "../testing/catalog.ts";
import { createTestRegistry } from "../testing/registry.ts";
import { AuthService, DEFAULT_MAX_FAILURES } from "./service.ts";

const PASSWORD = "startup-password";
// A route of this test only: every path the protocol declares is registered by the application.
const PROTECTED_PATH = "/api/test/protected";
const PROTECTED_URL = PROTECTED_PATH;

const silentLogger = createLogger({ level: "silent" });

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

    it("accepts the startup password, serves protected routes with Bearer auth, and revokes on logout", async () => {
        const app = makeApp(passwordAuth());

        const login = await app.inject({
            method: "POST",
            payload: { password: PASSWORD },
            url: HTTP_ENDPOINTS.authLogin.path,
        });
        expect(login.statusCode).toBe(200);
        expect(login.json()).toEqual({ authenticated: true, token: expect.any(String) as string });
        expect(login.headers["set-cookie"]).toBeUndefined();

        const { token } = login.json<{ token: string }>();
        const authorization = `Bearer ${token}`;

        const protectedResponse = await app.inject({
            headers: { authorization },
            method: "GET",
            url: PROTECTED_URL,
        });
        expect(protectedResponse.statusCode).toBe(200);

        const status = await app.inject({
            headers: { authorization },
            method: "GET",
            url: HTTP_ENDPOINTS.authStatus.path,
        });
        expect(status.json()).toEqual({ authenticated: true, authRequired: true });

        const logout = await app.inject({
            headers: { authorization },
            method: "POST",
            url: HTTP_ENDPOINTS.authLogout.path,
        });
        expect(logout.statusCode).toBe(200);
        expect(logout.json()).toEqual({ authenticated: false });
        expect(logout.headers["set-cookie"]).toBeUndefined();

        const afterLogout = await app.inject({
            headers: { authorization },
            method: "GET",
            url: PROTECTED_URL,
        });
        expect(afterLogout.statusCode).toBe(401);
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
