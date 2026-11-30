import type { CatalogMessage } from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { WS_ENDPOINTS } from "@pivia/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { ServerApp } from "../app.ts";

import { buildApp } from "../app.ts";
import { SESSION_COOKIE_NAME } from "../auth/cookie.ts";
import { AuthService } from "../auth/service.ts";
import { createLogger } from "../logger.ts";
import { createTestRegistry } from "../testing/registry.ts";
import { SessionCatalog } from "./catalog.ts";

const silentLogger = createLogger({ level: "silent" });

interface Connection {
    readonly received: CatalogMessage[];
    readonly socket: WebSocket;
}

interface RunningApp {
    readonly app: ServerApp;
    readonly sockets: WebSocket[];
    readonly wsUrl: string;
}

/** Text of one `ws` frame, which arrives as a Buffer unless the socket was started in binary mode. */
function frameText(data: unknown): string {
    if (typeof data === "string") {
        return data;
    }
    if (data instanceof ArrayBuffer) {
        return Buffer.from(data).toString("utf8");
    }
    if (Array.isArray(data)) {
        return Buffer.concat(data as Buffer[]).toString("utf8");
    }
    return Buffer.from(data as Buffer).toString("utf8");
}

const running: RunningApp[] = [];
const roots: string[] = [];

/** Open one upgrade request and record every message the server sends. */
function connect(target: RunningApp, cookie?: string): Promise<Connection> {
    const received: CatalogMessage[] = [];
    const socket = new WebSocket(target.wsUrl, cookie === undefined ? {} : { headers: { cookie } });
    target.sockets.push(socket);
    socket.on("message", (data) => {
        received.push(JSON.parse(frameText(data)) as CatalogMessage);
    });
    return new Promise((resolve, reject) => {
        socket.once("open", () => {
            resolve({ received, socket });
        });
        socket.once("error", reject);
    });
}

/** Real session file written through the SDK, so the catalog can read it. */
function createSession(dir: string, text: string): void {
    const manager = SessionManager.create(process.cwd(), dir);
    manager.appendMessage({ content: [{ text, type: "text" }], role: "user", timestamp: 0 });
}

function makeCatalog(): { catalog: SessionCatalog; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "pivia-socket-test-"));
    roots.push(dir);
    return { catalog: new SessionCatalog({ listDir: dir, logger: silentLogger }), dir };
}

/**
 * Start one application on an ephemeral loopback port.
 *
 * The upgrade runs through a real socket instead of `app.injectWS`: the injected request has no
 * `remoteAddress`, and Fastify's request logger reads it to derive `request.ip` behind the
 * `trustProxy` setting.
 */
async function startApp(
    catalog: SessionCatalog,
    auth = new AuthService({ kind: "disabled" }),
    heartbeatIntervalMs?: number,
): Promise<RunningApp> {
    const app = buildApp({
        auth,
        catalog,
        ...(heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs }),
        logger: silentLogger,
        registry: createTestRegistry(),
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const entry: RunningApp = {
        app,
        sockets: [],
        wsUrl: `${address.replace(/^http/, "ws")}${WS_ENDPOINTS.workspace.path}`,
    };
    running.push(entry);
    return entry;
}

/** Wait until `condition` holds so a test never depends on one fixed delay. */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
    const startedAt = Date.now();
    while (!condition()) {
        if (Date.now() - startedAt > timeoutMs) {
            throw new Error("Timed out waiting for a condition.");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

afterEach(async () => {
    for (const entry of running.splice(0)) {
        for (const socket of entry.sockets) {
            socket.terminate();
        }
        await entry.app.close();
    }
    for (const dir of roots.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("workspace socket", () => {
    it("sends one catalog snapshot on connect", async () => {
        const { catalog } = makeCatalog();
        const target = await startApp(catalog);

        const connection = await connect(target);

        await waitFor(() => connection.received.length === 1);
        const [snapshot] = connection.received;
        expect(snapshot).toMatchObject({ snapshot: { sessions: [] }, type: "catalog:snapshot" });
    });

    it("sends the application heartbeat so a client can tell a quiet catalog from a dead one", async () => {
        const { catalog } = makeCatalog();
        const target = await startApp(catalog, undefined, 25);

        const connection = await connect(target);

        await waitFor(() => connection.received.filter((message) => message.type === "heartbeat").length >= 2);
    });

    it("relays a changed session to clients that are already attached", async () => {
        const { catalog, dir } = makeCatalog();
        const target = await startApp(catalog);
        const first = await connect(target);
        await waitFor(() => first.received.length === 1);

        createSession(dir, "hello");
        const second = await connect(target);

        await waitFor(() => second.received.length === 1);
        await waitFor(() => first.received.length === 2);
        expect(first.received[1]).toMatchObject({
            session: { firstMessage: "hello", runtimeState: "idle" },
            type: "catalog:upsert",
        });
    });

    it("rejects an unauthenticated upgrade and accepts a session cookie", async () => {
        const { catalog } = makeCatalog();
        const auth = new AuthService({ kind: "password", password: "secret" });
        const target = await startApp(catalog, auth);

        await expect(connect(target)).rejects.toThrow("Unexpected server response: 401");

        const login = auth.login("secret", "127.0.0.1");
        if (login.kind !== "accepted") {
            throw new Error(`Expected the login to be accepted, got ${login.kind}.`);
        }
        const connection = await connect(target, `${SESSION_COOKIE_NAME}=${login.token}`);

        await waitFor(() => connection.received.length === 1);
        expect(connection.received[0]).toMatchObject({ type: "catalog:snapshot" });
    });
});
