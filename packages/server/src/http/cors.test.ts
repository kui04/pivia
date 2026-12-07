import { HTTP_ENDPOINTS, WS_ENDPOINTS } from "@pivia/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { BuildAppOptions, ServerApp } from "../app.ts";

import { buildApp } from "../app.ts";
import { AuthService } from "../auth/service.ts";
import { createLogger } from "../logger.ts";
import { createTestCatalog } from "../testing/catalog.ts";
import { createTestRegistry } from "../testing/registry.ts";

const silentLogger = createLogger({ level: "silent" });
const PROTECTED_PATH = "/api/test/protected";

describe("CORS hook", () => {
    const apps: ServerApp[] = [];

    const makeApp = (options: Partial<BuildAppOptions> = {}): ServerApp => {
        const app = buildApp({
            auth: new AuthService({ kind: "password", password: "secret" }),
            catalog: createTestCatalog(),
            logger: silentLogger,
            registry: createTestRegistry(),
            ...options,
        });
        app.get(PROTECTED_PATH, () => ({ ok: true }));
        apps.push(app);
        return app;
    };

    afterEach(async () => {
        for (const app of apps.splice(0)) {
            await app.close();
        }
    });

    it("adds wildcard CORS headers and exposes Retry-After by default", async () => {
        const response = await makeApp().inject({
            headers: { origin: "https://example.github.io" },
            method: "GET",
            url: HTTP_ENDPOINTS.health.path,
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers["access-control-allow-origin"]).toBe("*");
        expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
        expect(response.headers["access-control-expose-headers"]).toBe("Retry-After");
    });

    it("answers OPTIONS preflight on a protected route with 204 instead of 401 and honors PNA", async () => {
        const response = await makeApp().inject({
            headers: {
                "access-control-request-headers": "authorization, content-type",
                "access-control-request-method": "GET",
                "access-control-request-private-network": "true",
                origin: "https://example.github.io",
            },
            method: "OPTIONS",
            url: PROTECTED_PATH,
        });

        expect(response.statusCode).toBe(204);
        expect(response.headers["access-control-allow-origin"]).toBe("*");
        expect(response.headers["access-control-allow-headers"]).toBe("Authorization, Content-Type");
        expect(response.headers["access-control-allow-methods"]).toContain("GET");
        expect(response.headers["access-control-allow-private-network"]).toBe("true");
    });

    it("restricts CORS headers to configured corsOrigins", async () => {
        const app = makeApp({ corsOrigins: ["https://allowed.example"] });

        const allowed = await app.inject({
            headers: { origin: "https://allowed.example" },
            method: "GET",
            url: HTTP_ENDPOINTS.health.path,
        });
        expect(allowed.headers["access-control-allow-origin"]).toBe("https://allowed.example");
        expect(allowed.headers.vary).toBe("Origin");

        const rejectedGet = await app.inject({
            headers: { origin: "https://blocked.example" },
            method: "GET",
            url: HTTP_ENDPOINTS.health.path,
        });
        expect(rejectedGet.headers["access-control-allow-origin"]).toBeUndefined();

        const rejectedPreflight = await app.inject({
            headers: {
                "access-control-request-method": "GET",
                origin: "https://blocked.example",
            },
            method: "OPTIONS",
            url: PROTECTED_PATH,
        });
        expect(rejectedPreflight.statusCode).toBe(204);
        expect(rejectedPreflight.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("rejects WebSocket upgrades from disallowed origins with 403 when corsOrigins is configured", async () => {
        const app = makeApp({
            auth: new AuthService({ kind: "disabled" }),
            corsOrigins: ["https://allowed.example"],
        });
        const address = await app.listen({ host: "127.0.0.1", port: 0 });
        const wsUrl = `${address.replace(/^http/, "ws")}${WS_ENDPOINTS.client.path}`;

        await expect(
            new Promise((resolve, reject) => {
                const socket = new WebSocket(wsUrl, { headers: { origin: "https://blocked.example" } });
                socket.once("open", resolve);
                socket.once("error", reject);
            }),
        ).rejects.toThrow("Unexpected server response: 403");

        const allowed = await new Promise<WebSocket>((resolve, reject) => {
            const socket = new WebSocket(wsUrl, { headers: { origin: "https://allowed.example" } });
            socket.once("open", () => resolve(socket));
            socket.once("error", reject);
        });
        allowed.close();
    });
});
