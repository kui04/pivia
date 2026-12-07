import { type HealthResponse, HTTP_ENDPOINTS } from "@pivia/protocol";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";

import type { BuildAppOptions } from "./app.ts";
import type { ServerApp } from "./http/app.ts";

import { buildApp } from "./app.ts";
import { AuthService } from "./auth/service.ts";
import { createLogger } from "./logger.ts";
import { createTestCatalog } from "./testing/catalog.ts";
import { createTestRegistry } from "./testing/registry.ts";

const silentLogger = createLogger({ level: "silent" });

describe("buildApp", () => {
    const apps: ServerApp[] = [];

    const makeApp = (options: Partial<BuildAppOptions> = {}): ServerApp => {
        const app = buildApp({
            auth: new AuthService({ kind: "disabled" }),
            catalog: createTestCatalog(),
            logger: silentLogger,
            registry: createTestRegistry(),
            ...options,
        });
        apps.push(app);
        return app;
    };

    afterEach(async () => {
        for (const app of apps.splice(0)) {
            await app.close();
        }
    });

    it("serves the health route with the configured version and hostId", async () => {
        const app = makeApp({ hostId: "host-1", version: "1.2.3" });

        const response = await app.inject({ method: "GET", url: HTTP_ENDPOINTS.health.path });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ hostId: "host-1", status: "ok", version: "1.2.3" });
    });

    it("defaults the reported version and generates a non-empty hostId", async () => {
        const response = await makeApp().inject({ method: "GET", url: HTTP_ENDPOINTS.health.path });
        const body = response.json<HealthResponse>();

        expect(body.status).toBe("ok");
        expect(body.version).toBe("0.0.0");
        expect(body.hostId.length).toBeGreaterThan(0);
    });

    it("answers an unknown route with the standard error envelope", async () => {
        const response = await makeApp().inject({ method: "GET", url: "/api/nope" });

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ message: "Not found." });
    });

    it("rejects a body that violates the route schema and a body with unknown properties", async () => {
        const app = makeApp();
        app.post(
            "/test",
            { schema: { body: Type.Object({ name: Type.String() }, { additionalProperties: false }) } },
            () => ({ ok: true }),
        );

        const missingName = await app.inject({ method: "POST", payload: {}, url: "/test" });
        expect(missingName.statusCode).toBe(400);
        expect(missingName.json()).toHaveProperty("message");

        const unknownProperty = await app.inject({ method: "POST", payload: { extra: 1, name: "x" }, url: "/test" });
        expect(unknownProperty.statusCode).toBe(400);
        expect(unknownProperty.json()).toHaveProperty("message");
    });

    it("hides an unexpected failure behind the internal error envelope", async () => {
        const app = makeApp();
        app.get("/boom", () => {
            throw new Error("boom");
        });

        const response = await app.inject({ method: "GET", url: "/boom" });

        expect(response.statusCode).toBe(500);
        expect(response.json()).toEqual({ message: "Internal server error." });
    });
});
