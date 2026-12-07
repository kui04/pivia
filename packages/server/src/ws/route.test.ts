import type { WsClientMessage, WsServerMessage } from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionConfigSchema, WS_AUTH_TOKEN_PROTOCOL_PREFIX, WS_ENDPOINTS, WS_SUBPROTOCOL } from "@pivia/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Value } from "typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { ServerApp } from "../http/app.ts";
import type { SessionRuntime } from "../session/runtime/index.ts";

import { buildApp } from "../app.ts";
import { AuthService } from "../auth/service.ts";
import { createLogger } from "../logger.ts";
import { SessionRegistry } from "../session/registry.ts";
import { createSessionFixture, type SessionFixture } from "../testing/session.ts";
import { SessionCatalog } from "../workspace/catalog.ts";

const silentLogger = createLogger({ level: "silent" });

interface Connection {
    readonly closed: Promise<number>;
    readonly received: WsServerMessage[];
    readonly socket: WebSocket;
}

interface RunningApp {
    readonly app: ServerApp;
    readonly catalog: SessionCatalog;
    readonly registry: SessionRegistry;
    readonly sockets: WebSocket[];
    readonly wsUrl: string;
}

const running: RunningApp[] = [];
const dirs: string[] = [];

/** Open `/ws` and record every server message. */
function connect(target: RunningApp, protocols?: readonly string[]): Promise<Connection> {
    const received: WsServerMessage[] = [];
    const socket = new WebSocket(target.wsUrl, protocols === undefined ? undefined : [...protocols]);
    target.sockets.push(socket);
    socket.on("message", (data) => {
        received.push(JSON.parse(frameText(data)) as WsServerMessage);
    });
    const closed = new Promise<number>((resolve) => {
        socket.once("close", (code) => {
            resolve(code);
        });
    });
    return new Promise((resolve, reject) => {
        const connection = { closed, received, socket };
        socket.once("open", () => resolve(connection));
        socket.once("close", () => resolve(connection));
        socket.once("error", reject);
    });
}

/** Create a standalone session file in `dir` and return its id and path. */
function createSessionFile(dir: string, text: string, cwd = process.cwd()): { id: string; path: string } {
    const manager = SessionManager.create(cwd, dir);
    manager.appendMessage({ content: [{ text, type: "text" }], role: "user", timestamp: Date.now() });
    const path = manager.getSessionFile();
    if (path === undefined) {
        throw new Error("Expected a persisted session file path.");
    }
    return { id: manager.getSessionId(), path };
}

/** Text of one `ws` frame, which arrives as a Buffer unless binary mode was requested. */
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

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "pivia-ws-test-"));
    dirs.push(dir);
    return dir;
}

/** Wait for and return the first server message matching `predicate`. */
async function nextMessage<TType extends WsServerMessage["type"]>(
    connection: Connection,
    type: TType,
    predicate: (message: Extract<WsServerMessage, { type: TType }>) => boolean = () => true,
): Promise<Extract<WsServerMessage, { type: TType }>> {
    let found: Extract<WsServerMessage, { type: TType }> | undefined;
    await waitFor(() => {
        found = connection.received.find(
            (candidate): candidate is Extract<WsServerMessage, { type: TType }> =>
                candidate.type === type && predicate(candidate as Extract<WsServerMessage, { type: TType }>),
        );
        return found !== undefined;
    });
    if (found === undefined) {
        throw new Error(`Missing ${type} message.`);
    }
    return found;
}

/** Runtime currently held by `id`, or throw for tests. */
function runtimeOf(target: RunningApp, id: string): SessionRuntime {
    const runtime = target.registry.runtimeOf(id);
    if (runtime === undefined) {
        throw new Error(`Expected an open runtime for ${id}.`);
    }
    return runtime;
}

/** Send one typed client WebSocket message. */
function send(connection: Connection, message: WsClientMessage): void {
    connection.socket.send(JSON.stringify(message));
}

/** Start the full server on an ephemeral loopback port. */
async function startApp(
    options: {
        auth?: AuthService;
        fixture?: SessionFixture;
        heartbeatIntervalMs?: number;
        locate?: (id: string) => string | undefined;
    } = {},
): Promise<RunningApp> {
    const fixture = options.fixture ?? createSessionFixture();
    const catalog = new SessionCatalog({ listDir: fixture.sessionDir, logger: silentLogger });
    const registry = new SessionRegistry({
        agentDir: fixture.agentDir,
        locate: options.locate ?? ((id) => catalog.locate(id) ?? (id === fixture.id ? fixture.path : undefined)),
        logger: silentLogger,
        publishFacts: (id, facts) => catalog.publishFacts(id, facts),
        rememberFile: (id, path) => catalog.remember(id, path),
        sessionDir: fixture.sessionDir,
    });
    const app = buildApp({
        auth: options.auth ?? new AuthService({ kind: "disabled" }),
        catalog,
        ...(options.heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
        logger: silentLogger,
        registry,
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const entry: RunningApp = {
        app,
        catalog,
        registry,
        sockets: [],
        wsUrl: `${address.replace(/^http/, "ws")}${WS_ENDPOINTS.client.path}`,
    };
    running.push(entry);
    return entry;
}

/** Wait until `condition` holds so tests never depend on fixed delays. */
async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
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
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("multiplexed client socket (/ws)", () => {
    it("enforces authentication on upgrade via Sec-WebSocket-Protocol, selects pivia.v1, and streams the catalog snapshot", async () => {
        const auth = new AuthService({ kind: "password", password: "secret" });
        const target = await startApp({ auth });

        await expect(connect(target)).rejects.toThrow("Unexpected server response: 401");
        await expect(connect(target, [WS_SUBPROTOCOL, `${WS_AUTH_TOKEN_PROTOCOL_PREFIX}wrong`])).rejects.toThrow(
            "Unexpected server response: 401",
        );

        const login = auth.login("secret", "127.0.0.1");
        if (login.kind !== "accepted") {
            throw new Error(`Expected accepted login, got ${login.kind}.`);
        }

        const connection = await connect(target, [WS_SUBPROTOCOL, `${WS_AUTH_TOKEN_PROTOCOL_PREFIX}${login.token}`]);
        expect(connection.socket.protocol).toBe(WS_SUBPROTOCOL);
        const snapshot = await nextMessage(connection, "catalog:snapshot");
        expect(Array.isArray(snapshot.snapshot.sessions)).toBe(true);
    });

    it("streams catalog updates and bidirectional heartbeats on the same socket", async () => {
        const fixture = createSessionFixture();
        const target = await startApp({ fixture, heartbeatIntervalMs: 25 });
        const connection = await connect(target);
        await nextMessage(connection, "catalog:snapshot");

        const extra = createSessionFile(fixture.sessionDir, "catalog-check", fixture.cwd);
        // Opening a second client triggers a catalog rescan, which pushes `catalog:upsert` to the first.
        const secondConnection = await connect(target);
        await nextMessage(secondConnection, "catalog:snapshot");
        const upsert = await nextMessage(connection, "catalog:upsert", (msg) => msg.session.id === extra.id);
        expect(upsert.session.firstMessage).toBe("catalog-check");

        await waitFor(() => connection.received.filter((message) => message.type === "heartbeat").length >= 2);
        send(connection, { type: "heartbeat" });
        await waitFor(() => connection.received.filter((message) => message.type === "heartbeat").length >= 3);
    });

    it("creates a session with config and rejects invalid create requests without closing", async () => {
        const fixture = createSessionFixture();
        const target = await startApp({ fixture });
        const connection = await connect(target);

        send(connection, { cwd: "", requestId: "bad-create", type: "session:create" } as unknown as WsClientMessage);
        const invalid = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "bad-create");
        expect(invalid.code).toBe("invalid_request");

        send(connection, { cwd: fixture.cwd, requestId: "create-1", type: "session:create" });
        const created = await nextMessage(connection, "session:created", (msg) => msg.requestId === "create-1");
        expect(created.snapshot.sessionId).not.toBe(fixture.id);
        expect(Value.Check(SessionConfigSchema, created.snapshot.config)).toBe(true);
        expect(target.registry.runtimeOf(created.snapshot.sessionId)).toBeDefined();
    });

    it("attaches with resume cursor, handles missing sessions, and rejects duplicate or concurrent attaches", async () => {
        const fixture = createSessionFixture();
        const target = await startApp({ fixture });
        const connection = await connect(target);

        send(connection, { requestId: "missing-1", sessionId: "missing", type: "session:attach" });
        const missing = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "missing-1");
        expect(missing.code).toBe("not_found");

        // Send two attach requests back-to-back before the first finishes opening.
        send(connection, { requestId: "att-1", sessionId: fixture.id, type: "session:attach" });
        send(connection, { requestId: "att-2", sessionId: fixture.id, type: "session:attach" });

        const attached = await nextMessage(connection, "session:attached", (msg) => msg.requestId === "att-1");
        const duplicateConcurrent = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "att-2");
        expect(duplicateConcurrent.code).toBe("already_attached");
        expect(Value.Check(SessionConfigSchema, attached.snapshot.config)).toBe(true);

        // Sending another attach while already attached is also rejected.
        send(connection, { requestId: "att-3", sessionId: fixture.id, type: "session:attach" });
        const duplicateSteady = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "att-3");
        expect(duplicateSteady.code).toBe("already_attached");

        // Detach and reattach using the last entry cursor.
        const entries =
            attached.snapshot.transcript.entries.mode === "inline" ? attached.snapshot.transcript.entries.data : [];
        const lastId = entries.at(-1)?.id;
        send(connection, { requestId: "det-1", sessionId: fixture.id, type: "session:detach" });
        await nextMessage(connection, "session:detached", (msg) => msg.requestId === "det-1");

        send(connection, {
            entriesVersion: attached.snapshot.transcript.entriesVersion,
            requestId: "att-4",
            sessionId: fixture.id,
            ...(lastId === undefined ? {} : { since: lastId }),
            type: "session:attach",
        });
        const resumed = await nextMessage(connection, "session:attached", (msg) => msg.requestId === "att-4");
        if (lastId !== undefined) {
            expect(resumed.snapshot.transcript.mode).toBe("appended");
        }
    });

    it("multiplexes multiple sessions independently on one socket", async () => {
        const fixture = createSessionFixture("first");
        const second = createSessionFile(fixture.sessionDir, "second", fixture.cwd);
        const target = await startApp({
            fixture,
            locate: (id) => (id === fixture.id ? fixture.path : id === second.id ? second.path : undefined),
        });
        const connection = await connect(target);

        send(connection, { requestId: "a1", sessionId: fixture.id, type: "session:attach" });
        send(connection, { requestId: "a2", sessionId: second.id, type: "session:attach" });
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "a1");
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "a2");

        runtimeOf(target, fixture.id).session.setSessionName("alpha");
        runtimeOf(target, second.id).session.setSessionName("beta");

        await nextMessage(connection, "session:transcript", (msg) => msg.sessionId === fixture.id);
        await nextMessage(connection, "session:transcript", (msg) => msg.sessionId === second.id);

        // Detach the first session and verify the second one and catalog still function.
        send(connection, { requestId: "d1", sessionId: fixture.id, type: "session:detach" });
        await nextMessage(connection, "session:detached", (msg) => msg.requestId === "d1");

        send(connection, {
            command: { name: "beta-2", type: "set_session_name" },
            requestId: "cmd-b",
            sessionId: second.id,
            type: "session:command",
        });
        const cmdResult = await nextMessage(connection, "session:command-result", (msg) => msg.requestId === "cmd-b");
        expect(cmdResult.sessionId).toBe(second.id);
        expect(cmdResult.result).toEqual({ type: "set_session_name" });
    });

    it("runs session commands over WS, accepts large payloads, and rejects unattached or invalid commands", async () => {
        const fixture = createSessionFixture();
        const target = await startApp({ fixture });
        const connection = await connect(target);

        send(connection, {
            command: { type: "abort" },
            requestId: "cmd-unattached",
            sessionId: fixture.id,
            type: "session:command",
        });
        const unattached = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "cmd-unattached");
        expect(unattached.code).toBe("not_attached");

        send(connection, { requestId: "att-1", sessionId: fixture.id, type: "session:attach" });
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "att-1");

        // Large payload (> 2 MiB) passes MAX_WS_PAYLOAD_BYTES and reaches the SDK, which rejects due to no model.
        send(connection, {
            command: { message: "x".repeat(2 * 1024 * 1024), type: "prompt" },
            requestId: "cmd-big",
            sessionId: fixture.id,
            type: "session:command",
        });
        const bigRejected = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "cmd-big");
        expect(bigRejected.code).toBe("rejected");

        send(connection, {
            command: { modelId: "nope", provider: "nope", type: "set_model" },
            requestId: "cmd-model",
            sessionId: fixture.id,
            type: "session:command",
        });
        const modelRejected = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "cmd-model");
        expect(modelRejected).toMatchObject({ code: "rejected", message: "Model not found: nope/nope" });

        send(connection, {
            command: { name: "renamed-via-ws", type: "set_session_name" },
            requestId: "cmd-ok",
            sessionId: fixture.id,
            type: "session:command",
        });
        const ok = await nextMessage(connection, "session:command-result", (msg) => msg.requestId === "cmd-ok");
        expect(ok.result).toEqual({ type: "set_session_name" });
    });

    it("relays extension dialogs and accepts ui-response over WS", async () => {
        const fixture = createSessionFixture();
        const target = await startApp({ fixture });
        const connection = await connect(target);

        send(connection, {
            requestId: "ui-unattached",
            response: { id: "d1", type: "extension_ui_response", value: "x" },
            sessionId: fixture.id,
            type: "session:ui-response",
        });
        expect((await nextMessage(connection, "ws:error", (msg) => msg.requestId === "ui-unattached")).code).toBe(
            "not_attached",
        );

        send(connection, { requestId: "att-1", sessionId: fixture.id, type: "session:attach" });
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "att-1");

        const runtime = runtimeOf(target, fixture.id);
        const answer = runtime.ui.context.confirm("Delete?", "This cannot be undone.");
        const uiReq = await nextMessage(connection, "session:ui-request", (msg) => msg.sessionId === fixture.id);
        expect(uiReq.request).toMatchObject({ method: "confirm", title: "Delete?" });

        send(connection, {
            requestId: "ui-ok",
            response: { confirmed: true, id: uiReq.request.id, type: "extension_ui_response" },
            sessionId: fixture.id,
            type: "session:ui-response",
        });
        await nextMessage(connection, "session:ui-response-result", (msg) => msg.requestId === "ui-ok");
        const resolved = await nextMessage(connection, "session:ui-resolved", (msg) => msg.sessionId === fixture.id);
        expect(resolved.id).toBe(uiReq.request.id);
        await expect(answer).resolves.toBe(true);

        send(connection, {
            requestId: "ui-stale",
            response: { id: uiReq.request.id, type: "extension_ui_response", value: "late" },
            sessionId: fixture.id,
            type: "session:ui-response",
        });
        const stale = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "ui-stale");
        expect(stale.code).toBe("rejected");
    });

    it("re-keys an attachment on session:replaced and emits a fresh snapshot", async () => {
        const fixture = createSessionFixture();
        const target = await startApp({ fixture });
        const connection = await connect(target);

        send(connection, { requestId: "att-1", sessionId: fixture.id, type: "session:attach" });
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "att-1");
        const runtime = runtimeOf(target, fixture.id);

        const result = await runtime.newSession();
        expect(result.cancelled).toBe(false);
        const nextId = runtime.sessionId;
        expect(nextId).not.toBe(fixture.id);

        const replaced = await nextMessage(connection, "session:replaced");
        expect(replaced).toEqual({ nextSessionId: nextId, sessionId: fixture.id, type: "session:replaced" });

        const snap = await nextMessage(connection, "session:snapshot", (msg) => msg.sessionId === nextId);
        expect(snap.snapshot.sessionId).toBe(nextId);
        expect(Value.Check(SessionConfigSchema, snap.snapshot.config)).toBe(true);

        // Old id is no longer attached; new id accepts commands.
        send(connection, {
            command: { name: "stale", type: "set_session_name" },
            requestId: "cmd-old",
            sessionId: fixture.id,
            type: "session:command",
        });
        expect((await nextMessage(connection, "ws:error", (msg) => msg.requestId === "cmd-old")).code).toBe(
            "not_attached",
        );

        send(connection, {
            command: { name: "active", type: "set_session_name" },
            requestId: "cmd-new",
            sessionId: nextId,
            type: "session:command",
        });
        const cmdNew = await nextMessage(connection, "session:command-result", (msg) => msg.requestId === "cmd-new");
        expect(cmdNew.sessionId).toBe(nextId);
    });

    it("notifies session:closed when a runtime disposes without closing the multiplexed socket", async () => {
        const fixture = createSessionFixture();
        const second = createSessionFile(fixture.sessionDir, "survivor", fixture.cwd);
        const target = await startApp({
            fixture,
            locate: (id) => (id === fixture.id ? fixture.path : id === second.id ? second.path : undefined),
        });
        const connection = await connect(target);

        send(connection, { requestId: "a1", sessionId: fixture.id, type: "session:attach" });
        send(connection, { requestId: "a2", sessionId: second.id, type: "session:attach" });
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "a1");
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "a2");

        await runtimeOf(target, fixture.id).dispose();

        const closed = await nextMessage(connection, "session:closed", (msg) => msg.sessionId === fixture.id);
        expect(closed.message).toBe("The session was closed.");

        // Socket stays alive for the surviving session.
        send(connection, {
            command: { name: "still-here", type: "set_session_name" },
            requestId: "cmd-2",
            sessionId: second.id,
            type: "session:command",
        });
        await nextMessage(connection, "session:command-result", (msg) => msg.requestId === "cmd-2");
    });

    it("reports ws:error for malformed JSON and schema errors while keeping the socket open", async () => {
        const target = await startApp({ fixture: createSessionFixture() });
        const connection = await connect(target);
        await nextMessage(connection, "catalog:snapshot");

        connection.socket.send("{not-json");
        const jsonErr = await nextMessage(connection, "ws:error", (msg) => msg.requestId === undefined);
        expect(jsonErr.code).toBe("invalid_request");

        connection.socket.send(JSON.stringify({ requestId: "bad-1", type: "unknown_type" }));
        const schemaErr = await nextMessage(connection, "ws:error", (msg) => msg.requestId === "bad-1");
        expect(schemaErr.code).toBe("invalid_request");

        // Connection still works afterwards.
        const dir = makeTempDir();
        send(connection, { cwd: dir, requestId: "ok-create", type: "session:create" });
        await nextMessage(connection, "session:created", (msg) => msg.requestId === "ok-create");
    });

    it("releases all attached sessions when the client socket disconnects", async () => {
        const fixture = createSessionFixture();
        const second = createSessionFile(fixture.sessionDir, "second", fixture.cwd);
        const target = await startApp({
            fixture,
            locate: (id) => (id === fixture.id ? fixture.path : id === second.id ? second.path : undefined),
        });
        const connection = await connect(target);

        send(connection, { requestId: "a1", sessionId: fixture.id, type: "session:attach" });
        send(connection, { requestId: "a2", sessionId: second.id, type: "session:attach" });
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "a1");
        await nextMessage(connection, "session:attached", (msg) => msg.requestId === "a2");

        connection.socket.close();
        await connection.closed;

        await waitFor(
            () =>
                target.registry.runtimeOf(fixture.id) === undefined &&
                target.registry.runtimeOf(second.id) === undefined,
        );
    });
});
