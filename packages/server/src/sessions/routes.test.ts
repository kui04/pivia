import type { CreateSessionResponse, SessionDetailResponse, SessionListResponse } from "@pivia/protocol";

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { createFakeRuntimeHarness, type FakeRuntimeHarness } from "../testing/fake-runtime.ts";
import { SessionCatalog } from "./catalog.ts";
import { SessionRegistry } from "./runtime.ts";

describe("session routes", () => {
    const apps: ReturnType<typeof buildApp>[] = [];
    const tempDirs: string[] = [];

    afterEach(async () => {
        let app = apps.pop();
        while (app !== undefined) {
            await app.close();
            app = apps.pop();
        }
        let dir = tempDirs.pop();
        while (dir !== undefined) {
            rmSync(dir, { force: true, recursive: true });
            dir = tempDirs.pop();
        }
    });

    function createSessionDir(): string {
        const dir = mkdtempSync(join(tmpdir(), "pivia-app-sessions-"));
        tempDirs.push(dir);
        return dir;
    }

    function writeSessionFixture(dir: string, id: string, text: string): void {
        const timestamp = "2026-04-01T00:00:00.000Z";
        const header = { cwd: "/tmp/pivia-project", id, timestamp, type: "session", version: 3 };
        const message = {
            id: "entry-1",
            message: { content: text, role: "user", timestamp: Date.parse(timestamp) },
            parentId: null,
            timestamp,
            type: "message",
        };
        writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify(header)}\n${JSON.stringify(message)}\n`, "utf8");
    }

    function createReadOnlyApp(sessionDir: string): ReturnType<typeof buildApp> {
        const app = buildApp({
            auth: { password: "secret" },
            logger: createLogger({ level: "silent" }),
            sessions: new SessionCatalog({
                agentDir: sessionDir,
                cwd: sessionDir,
                env: {},
                logger: createLogger({ level: "silent" }),
                sessionDir,
            }),
        });
        apps.push(app);
        return app;
    }

    function createLifecycleFixture(): {
        readonly app: ReturnType<typeof buildApp>;
        readonly authHeaders: { readonly authorization: string };
        readonly harness: FakeRuntimeHarness;
        readonly projectDir: string;
        readonly registry: SessionRegistry;
        readonly root: string;
    } {
        const root = mkdtempSync(join(tmpdir(), "pivia-session-routes-"));
        tempDirs.push(root);
        const projectDir = join(root, "project");
        mkdirSync(projectDir, { recursive: true });
        const sessionDir = join(root, "sessions");
        mkdirSync(sessionDir, { recursive: true });
        const logger = createLogger({ level: "silent" });
        const catalog = new SessionCatalog({ agentDir: root, cwd: root, env: {}, logger, sessionDir });
        const harness = createFakeRuntimeHarness();
        const registry = new SessionRegistry({
            agentDir: root,
            catalog,
            diskSync: { enabled: false },
            idleTimeoutMs: 0,
            logger,
            runtimeFactory: harness.factory,
        });
        const app = buildApp({ auth: { password: "secret" }, logger, registry, sessions: catalog });
        apps.push(app);
        return { app, authHeaders: { authorization: "Bearer secret" }, harness, projectDir, registry, root };
    }

    it("requires authentication for both session endpoints", async () => {
        const sessionDir = createSessionDir();
        writeSessionFixture(sessionDir, "session-alpha", "alpha question");
        const app = createReadOnlyApp(sessionDir);

        const list = await app.inject({ method: "GET", url: "/api/sessions" });
        expect(list.statusCode).toBe(401);
        expect(list.json()).toEqual({ error: "unauthorized", message: "Authentication required." });

        const detail = await app.inject({ method: "GET", url: "/api/sessions/session-alpha" });
        expect(detail.statusCode).toBe(401);
        expect(detail.json()).toEqual({ error: "unauthorized", message: "Authentication required." });
    });

    it("returns a list and one detail with a bearer credential", async () => {
        const sessionDir = createSessionDir();
        writeSessionFixture(sessionDir, "session-alpha", "alpha question");
        writeSessionFixture(sessionDir, "session-beta", "beta question");
        const app = createReadOnlyApp(sessionDir);

        const list = await app.inject({
            headers: { authorization: "Bearer secret" },
            method: "GET",
            url: "/api/sessions",
        });
        expect(list.statusCode).toBe(200);
        const listBody = list.json<SessionListResponse>();
        expect(listBody.sessions.map((session) => session.id).sort()).toEqual(["session-alpha", "session-beta"]);
        expect(Number.isFinite(listBody.updatedAtMs)).toBe(true);
        expect(listBody.cursor.epoch.length).toBeGreaterThan(0);
        expect(listBody.cursor.seq).toBe(0);
        expect(list.body).not.toContain("allMessagesText");
        expect(list.body).not.toContain(sessionDir);

        const detail = await app.inject({
            headers: { authorization: "Bearer secret" },
            method: "GET",
            url: "/api/sessions/session-alpha",
        });
        expect(detail.statusCode).toBe(200);
        const detailBody = detail.json<SessionDetailResponse>();
        expect(detailBody.session).toMatchObject({ firstMessage: "alpha question", id: "session-alpha" });
        expect(detailBody.entries[0]).toMatchObject({ id: "session-alpha", type: "session", version: 3 });
        expect(detailBody.entries).toHaveLength(2);
        expect(detail.body).not.toContain("allMessagesText");
        expect(detail.body).not.toContain(sessionDir);
    });

    it("returns 400 for invalid ids and 404 for unknown sessions", async () => {
        const sessionDir = createSessionDir();
        writeSessionFixture(sessionDir, "session-alpha", "alpha question");
        const app = createReadOnlyApp(sessionDir);
        const headers = { authorization: "Bearer secret" };

        const invalid = await app.inject({ headers, method: "GET", url: "/api/sessions/%21invalid" });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json()).toEqual({ error: "invalid_request", message: "Invalid session id." });

        // The router resolves the dot segments of `%2e%2e` before route matching, so this path
        // never reaches the handler and the not-found handler rejects it.
        const dotSegments = await app.inject({ headers, method: "GET", url: "/api/sessions/%2e%2e" });
        expect(dotSegments.statusCode).toBe(404);
        expect(dotSegments.json()).toEqual({ error: "not_found", message: "Not found." });

        const encodedSlash = await app.inject({ headers, method: "GET", url: "/api/sessions/..%2Fescape" });
        expect(encodedSlash.statusCode).toBe(400);
        expect(encodedSlash.json()).toEqual({ error: "invalid_request", message: "Invalid session id." });

        const encodedDotSlash = await app.inject({ headers, method: "GET", url: "/api/sessions/%2e%2e%2Fescape" });
        expect(encodedDotSlash.statusCode).toBe(400);
        expect(encodedDotSlash.json()).toEqual({ error: "invalid_request", message: "Invalid session id." });

        const missing = await app.inject({ headers, method: "GET", url: "/api/sessions/session-unknown" });
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toEqual({ error: "not_found", message: "Session not found." });
    });

    it("requires auth and validates the cwd for POST /api/sessions", async () => {
        const fixture = createLifecycleFixture();

        const unauthenticated = await fixture.app.inject({
            method: "POST",
            payload: { cwd: fixture.projectDir },
            url: "/api/sessions",
        });
        expect(unauthenticated.statusCode).toBe(401);

        const missingBody = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: {},
            url: "/api/sessions",
        });
        expect(missingBody.statusCode).toBe(400);

        const extraField = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: { cwd: fixture.projectDir, extra: true },
            url: "/api/sessions",
        });
        expect(extraField.statusCode).toBe(400);

        const missingDir = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: { cwd: join(fixture.root, "missing") },
            url: "/api/sessions",
        });
        expect(missingDir.statusCode).toBe(400);
        expect(missingDir.json()).toMatchObject({ error: "directory_not_found" });

        const createdWithDir = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: { createDirectory: true, cwd: join(fixture.root, "created-on-demand") },
            url: "/api/sessions",
        });
        expect(createdWithDir.statusCode).toBe(201);
        expect(createdWithDir.json<CreateSessionResponse>().session.cwd).toBe(
            realpathSync(join(fixture.root, "created-on-demand")),
        );

        const filePath = join(fixture.root, "file.txt");
        writeFileSync(filePath, "file", "utf8");
        const notDirectory = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: { cwd: filePath },
            url: "/api/sessions",
        });
        expect(notDirectory.statusCode).toBe(400);
        expect(notDirectory.json()).toMatchObject({ error: "invalid_request" });

        const created = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: { cwd: fixture.projectDir },
            url: "/api/sessions",
        });
        expect(created.statusCode).toBe(201);
        const body = created.json<CreateSessionResponse>();
        expect(body.session).toMatchObject({
            attachedClients: 0,
            cwd: realpathSync(fixture.projectDir),
            firstMessage: "(no messages)",
        });
        expect(["starting", "idle"]).toContain(body.session.runtimeState);
        expect(body.session.id.length).toBeGreaterThan(0);
        expect(created.body).not.toContain("sessionFile");

        const list = await fixture.app.inject({ headers: fixture.authHeaders, method: "GET", url: "/api/sessions" });
        expect(list.statusCode).toBe(200);
        expect(list.json<SessionListResponse>().sessions.map((session) => session.id)).toContain(body.session.id);

        const detail = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: `/api/sessions/${body.session.id}`,
        });
        expect(detail.statusCode).toBe(200);
        expect(detail.json<SessionDetailResponse>().entries[0]).toMatchObject({
            id: body.session.id,
            type: "session",
        });
    });

    it("closes an active session and reports unknown or invalid ids", async () => {
        const fixture = createLifecycleFixture();
        const create = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            payload: { cwd: fixture.projectDir },
            url: "/api/sessions",
        });
        expect(create.statusCode).toBe(201);
        const { id } = create.json<CreateSessionResponse>().session;

        const closed = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            url: `/api/sessions/${id}/close`,
        });
        expect(closed.statusCode).toBe(200);
        expect(closed.json()).toEqual({ closed: true });
        expect(fixture.registry.activeSessionCount).toBe(0);

        const again = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            url: `/api/sessions/${id}/close`,
        });
        expect(again.statusCode).toBe(200);
        expect(again.json()).toEqual({ closed: false });

        const unknown = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            url: "/api/sessions/session-unknown/close",
        });
        expect(unknown.statusCode).toBe(200);
        expect(unknown.json()).toEqual({ closed: false });

        const invalid = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "POST",
            url: "/api/sessions/%21invalid/close",
        });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json()).toEqual({ error: "invalid_request", message: "Invalid session id." });
    });

    it("supports incremental slice queries and compresses session endpoints without compressing auth routes", async () => {
        const sessionDir = createSessionDir();
        const longText = "x".repeat(2048);
        writeSessionFixture(sessionDir, "session-slice", longText);
        const app = createReadOnlyApp(sessionDir);
        const headers = { "accept-encoding": "gzip", authorization: "Bearer secret" };

        const full = await app.inject({ headers, method: "GET", url: "/api/sessions/session-slice" });
        expect(full.statusCode).toBe(200);
        expect(full.headers["content-encoding"]).toBe("gzip");

        const fullBody = JSON.parse(gunzipSync(full.rawPayload).toString("utf8")) as SessionDetailResponse;
        expect(fullBody.entriesVersion).toBeTruthy();
        expect(fullBody.baseEntryCount).toBe(0);
        expect(fullBody.entries).toHaveLength(2);

        const slice = await app.inject({
            headers: { authorization: "Bearer secret" },
            method: "GET",
            url: `/api/sessions/session-slice?entriesVersion=${encodeURIComponent(fullBody.entriesVersion ?? "")}&afterCount=1&afterEntryId=session-slice`,
        });
        expect(slice.statusCode).toBe(200);
        const sliceBody = slice.json<SessionDetailResponse>();
        expect(sliceBody.baseEntryCount).toBe(1);
        expect(sliceBody.entries).toHaveLength(1);

        // Auth routes must remain uncompressed even with accept-encoding: gzip (global: false).
        const authStatus = await app.inject({
            headers: { "accept-encoding": "gzip" },
            method: "GET",
            url: "/api/auth/status",
        });
        expect(authStatus.statusCode).toBe(200);
        expect(authStatus.headers["content-encoding"]).toBeUndefined();
    });
});
