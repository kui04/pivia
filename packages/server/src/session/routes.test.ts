import type { SessionBranchResponse, SessionTranscript } from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { buildEndpointUrl, sessionHttpEndpoints } from "@pivia/protocol";
import { afterEach, describe, expect, it } from "vitest";

import type { ServerApp } from "../http/app.ts";
import type { SessionCatalog } from "../workspace/catalog.ts";

import { buildApp } from "../app.ts";
import { AuthService } from "../auth/service.ts";
import { createLogger } from "../logger.ts";
import { createTestCatalog } from "../testing/catalog.ts";
import { createSessionFixture, type SessionFixture } from "../testing/session.ts";
import { SessionRegistry } from "./registry.ts";
import { SESSION_ENTRIES_VERSION } from "./runtime/index.ts";

const silentLogger = createLogger({ level: "silent" });

/** Application plus the catalog and registry its routes read. */
interface Harness {
    readonly app: ServerApp;
    readonly catalog: SessionCatalog;
    readonly registry: SessionRegistry;
}

describe("session routes", () => {
    const apps: ServerApp[] = [];

    const start = (fixture: SessionFixture): Harness => {
        const catalog = createTestCatalog({ listDir: fixture.sessionDir });
        const registry = new SessionRegistry({
            agentDir: fixture.agentDir,
            locate: (id) => (id === fixture.id ? fixture.path : undefined),
            logger: silentLogger,
            publishFacts: () => {},
            rememberFile: (id, path) => catalog.remember(id, path),
            sessionDir: fixture.sessionDir,
        });
        const app = buildApp({
            auth: new AuthService({ kind: "disabled" }),
            catalog,
            logger: silentLogger,
            registry,
        });
        apps.push(app);
        return { app, catalog, registry };
    };

    afterEach(async () => {
        for (const app of apps.splice(0)) {
            await app.close();
        }
    });

    /** Read the transcript endpoint, optionally with a resume cursor. */
    const read = async (app: ServerApp, id: string, query?: Readonly<Record<string, string>>) => {
        return await app.inject({
            method: "GET",
            url: buildEndpointUrl(
                sessionHttpEndpoints.sessionTranscript,
                { id },
                query === undefined ? undefined : new URLSearchParams(query),
            ),
        });
    };

    /** Create a branch of one session. */
    const branch = async (app: ServerApp, id: string, payload: Readonly<Record<string, unknown>>) => {
        return await app.inject({
            method: "POST",
            payload,
            url: buildEndpointUrl(sessionHttpEndpoints.sessionBranch, { id }),
        });
    };

    it("answers the full transcript of an attached session", async () => {
        const fixture = createSessionFixture();
        const { app, registry } = start(fixture);
        await registry.attach(fixture.id);

        const response = await read(app, fixture.id);
        const body = response.json<SessionTranscript>();

        expect(response.statusCode).toBe(200);
        expect(body.mode).toBe("full");
        expect(body.entriesVersion).toBe(SESSION_ENTRIES_VERSION);
        expect(body.entries.mode).toBe("inline");
        if (body.entries.mode === "inline") {
            expect(body.entries.data[0]).toMatchObject({ type: "message" });
            expect(body.leafId).toBe(body.entries.data.at(-1)?.id);
        }
    });

    it("answers the entries appended after the client cursor", async () => {
        const fixture = createSessionFixture();
        const { app, registry } = start(fixture);
        await registry.attach(fixture.id);
        const full = (await read(app, fixture.id)).json<SessionTranscript>();
        const last = full.entries.mode === "inline" ? full.entries.data.at(-1) : undefined;
        if (last === undefined) {
            throw new Error("The fixture transcript is empty.");
        }

        const response = await read(app, fixture.id, { entriesVersion: SESSION_ENTRIES_VERSION, since: last.id });
        const body = response.json<SessionTranscript>();

        expect(body.mode).toBe("appended");
        expect(body.leafId).toBe(last.id);
        expect(body.entries).toEqual({ data: [], mode: "inline" });
    });

    it("falls back to the full transcript for a stale entry shapes version", async () => {
        const fixture = createSessionFixture();
        const { app, registry } = start(fixture);
        await registry.attach(fixture.id);
        const full = (await read(app, fixture.id)).json<SessionTranscript>();
        const last = full.entries.mode === "inline" ? full.entries.data.at(-1) : undefined;
        if (last === undefined) {
            throw new Error("The fixture transcript is empty.");
        }

        const response = await read(app, fixture.id, { entriesVersion: "0:stale", since: last.id });

        expect(response.json<SessionTranscript>().mode).toBe("full");
    });

    it("falls back to the full transcript for an unknown entry id", async () => {
        const fixture = createSessionFixture();
        const { app, registry } = start(fixture);
        await registry.attach(fixture.id);

        const response = await read(app, fixture.id, { entriesVersion: SESSION_ENTRIES_VERSION, since: "missing" });

        expect(response.json<SessionTranscript>().mode).toBe("full");
    });

    it("carries a slice above the socket limit inline over HTTP", async () => {
        const fixture = createSessionFixture("x".repeat(70 * 1024));
        const { app, registry } = start(fixture);
        await registry.attach(fixture.id);

        const response = await read(app, fixture.id);
        const body = response.json<SessionTranscript>();

        expect(response.statusCode).toBe(200);
        // A fetch instruction here would send the client in a loop back to this same route.
        expect(body.entries.mode).toBe("inline");
        if (body.entries.mode === "inline") {
            expect(body.entries.data.length).toBeGreaterThan(0);
        }
    });

    it("answers 409 while the session has no attached runtime", async () => {
        const fixture = createSessionFixture();
        const { app, registry } = start(fixture);

        const response = await read(app, fixture.id);

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ message: "The session is not attached." });
        // Reading must not open a runtime: a second one on the same file would overwrite its leaf.
        expect(registry.runtimeOf(fixture.id)).toBeUndefined();
    });

    it("rejects a query parameter the protocol does not declare", async () => {
        const fixture = createSessionFixture();
        const { app, registry } = start(fixture);
        await registry.attach(fixture.id);

        const response = await read(app, fixture.id, { unknown: "1" });

        expect(response.statusCode).toBe(400);
    });

    it("clones a session at its leaf and makes the branch locatable", async () => {
        const fixture = createSessionFixture();
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, fixture.id, {});

        expect(response.statusCode).toBe(201);
        const body = response.json<SessionBranchResponse>();
        expect(body.selectedText).toBeNull();
        expect(body.sessionId).not.toBe(fixture.id);
        // The client opens this session right after the response, so the catalog must know it now.
        expect(catalog.locate(body.sessionId)).toBeDefined();
    });

    it("branches before a user message and returns its text", async () => {
        const fixture = createSessionFixture("first");
        const manager = SessionManager.open(fixture.path);
        manager.appendMessage({ content: "second", role: "user", timestamp: Date.now() });
        const [first, second] = manager.getEntries();
        if (first === undefined || second === undefined) {
            throw new Error("The fixture session holds fewer entries than expected.");
        }
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, fixture.id, { entryId: second.id, position: "before" });

        expect(response.statusCode).toBe(201);
        const body = response.json<SessionBranchResponse>();
        expect(body.selectedText).toBe("second");
        const branchPath = catalog.locate(body.sessionId);
        if (branchPath === undefined) {
            throw new Error("The branch is not in the catalog.");
        }
        const branched = SessionManager.open(branchPath);
        expect(branched.getEntry(first.id)).toBeDefined();
        expect(branched.getEntry(second.id)).toBeUndefined();
    });

    it("keeps the selected entry when the branch ends at it", async () => {
        const fixture = createSessionFixture("first");
        const manager = SessionManager.open(fixture.path);
        manager.appendMessage({ content: "second", role: "user", timestamp: Date.now() });
        const second = manager.getEntries()[1];
        if (second === undefined) {
            throw new Error("The fixture session holds fewer entries than expected.");
        }
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, fixture.id, { entryId: second.id, position: "at" });

        expect(response.statusCode).toBe(201);
        const body = response.json<SessionBranchResponse>();
        expect(body.selectedText).toBeNull();
        const branchPath = catalog.locate(body.sessionId);
        if (branchPath === undefined) {
            throw new Error("The branch is not in the catalog.");
        }
        expect(SessionManager.open(branchPath).getEntry(second.id)).toBeDefined();
    });

    it("answers 404 for a session no file holds", async () => {
        const fixture = createSessionFixture();
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, "missing", {});

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ message: "Session not found." });
    });

    it("answers 400 for an entry the session does not hold", async () => {
        const fixture = createSessionFixture();
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, fixture.id, { entryId: "missing", position: "at" });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ message: "The session has no such entry." });
    });

    it("answers 400 when a branch before an entry ends at a non-message", async () => {
        const fixture = createSessionFixture();
        const customId = SessionManager.open(fixture.path).appendCustomEntry("test");
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, fixture.id, { entryId: customId, position: "before" });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ message: "A branch before an entry needs a user message." });
    });

    it("answers 409 when the branch would hold no conversation", async () => {
        const fixture = createSessionFixture();
        const message = SessionManager.open(fixture.path).getEntries()[0];
        if (message === undefined) {
            throw new Error("The fixture session holds no entry.");
        }
        const { app, catalog } = start(fixture);
        await catalog.remember(fixture.id, fixture.path);

        const response = await branch(app, fixture.id, { entryId: message.id, position: "before" });

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ message: "The branch would hold no conversation." });
    });
});
