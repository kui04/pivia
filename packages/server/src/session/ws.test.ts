import type { SessionMessage } from "@pivia/protocol";

import { buildEndpointUrl, SESSION_CLOSE_CODE, WS_CLOSE_CODE, WS_ENDPOINTS } from "@pivia/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { ServerApp } from "../app.ts";
import type { SessionRuntimeFacts } from "../workspace/wire/index.ts";

import { buildApp } from "../app.ts";
import { AuthService } from "../auth/service.ts";
import { createLogger } from "../logger.ts";
import { createTestCatalog } from "../testing/catalog.ts";
import { createSessionFixture, type SessionFixture } from "../testing/session.ts";
import { SessionRegistry } from "./registry.ts";

const silentLogger = createLogger({ level: "silent" });

interface Connection {
    readonly closed: Promise<number>;
    readonly received: SessionMessage[];
    readonly socket: WebSocket;
}

interface RunningSessionApp {
    readonly app: ServerApp;
    readonly facts: Array<{ facts: SessionRuntimeFacts; id: string }>;
    readonly registry: SessionRegistry;
    readonly sockets: WebSocket[];
    readonly wsUrl: string;
}

const running: RunningSessionApp[] = [];

/** Open one upgrade request and record every message the server sends. */
function connect(target: RunningSessionApp, path: string): Promise<Connection> {
    const received: SessionMessage[] = [];
    const socket = new WebSocket(`${target.wsUrl}${path}`);
    target.sockets.push(socket);
    socket.on("message", (data) => {
        received.push(JSON.parse(frameText(data)) as SessionMessage);
    });
    const closed = new Promise<number>((resolve) => {
        socket.once("close", (code) => {
            resolve(code);
        });
    });
    return new Promise((resolve, reject) => {
        const connection = { closed, received, socket };
        // A server that refuses the attachment closes at once, so the socket may never open.
        socket.once("open", () => resolve(connection));
        socket.once("close", () => resolve(connection));
        socket.once("error", reject);
    });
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

/** One message of a kind the test waits for, or a failure naming the missing kind. */
function messageOf<TType extends SessionMessage["type"]>(
    messages: readonly SessionMessage[],
    type: TType,
): Extract<SessionMessage, { type: TType }> {
    const message = messages.find((candidate) => candidate.type === type);
    if (message === undefined) {
        throw new Error(`The server sent no ${type} message.`);
    }
    return message as Extract<SessionMessage, { type: TType }>;
}

/** Runtime the socket opened for one session. */
function runtimeOf(target: RunningSessionApp, id: string) {
    const runtime = target.registry.runtimeOf(id);
    if (runtime === undefined) {
        throw new Error("The session has no open runtime.");
    }
    return runtime;
}

function sessionPath(id: string): string {
    return buildEndpointUrl(WS_ENDPOINTS.session, { id });
}

/** Start one application on an ephemeral loopback port, with a registry over the fixture's files. */
async function startApp(fixture: SessionFixture, heartbeatIntervalMs?: number): Promise<RunningSessionApp> {
    const facts: Array<{ facts: SessionRuntimeFacts; id: string }> = [];
    const registry = new SessionRegistry({
        agentDir: fixture.agentDir,
        locate: (id) => (id === fixture.id ? fixture.path : undefined),
        logger: silentLogger,
        publishFacts: (id, published) => facts.push({ facts: published, id }),
        rememberFile: () => Promise.resolve(),
        sessionDir: fixture.sessionDir,
    });
    const app = buildApp({
        auth: new AuthService({ kind: "disabled" }),
        catalog: createTestCatalog(),
        ...(heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs }),
        logger: silentLogger,
        registry,
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const entry: RunningSessionApp = {
        app,
        facts,
        registry,
        sockets: [],
        wsUrl: address.replace(/^http/, "ws"),
    };
    running.push(entry);
    return entry;
}

/** Wait until `condition` holds so a test never depends on one fixed delay. */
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
});

describe("session socket", () => {
    it("sends a snapshot of the session on attach", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));

        await waitFor(() => connection.received.length === 1);
        const snapshot = messageOf(connection.received, "session:snapshot").snapshot;

        expect(snapshot.sessionId).toBe(fixture.id);
        expect(snapshot.liveMessage).toBeNull();
        expect(snapshot.pendingUiRequests).toEqual([]);
        expect(snapshot.state).toMatchObject({ isStreaming: false });
        expect(snapshot.ui).toEqual({ statuses: [], title: null, widgets: [] });
        expect(snapshot.transcript.mode).toBe("full");
        // Binding the session appends its setup entries after the fixture's message.
        const entries = snapshot.transcript.entries;
        expect(entries.mode).toBe("inline");
        if (entries.mode === "inline") {
            expect(entries.data[0]).toMatchObject({ type: "message" });
        }
    });

    it("sends the application heartbeat so a client can tell a quiet stream from a dead one", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture, 25);
        const connection = await connect(target, sessionPath(fixture.id));

        await waitFor(() => connection.received.filter((message) => message.type === "heartbeat").length >= 2);

        // The client's own heartbeat is the only frame it sends; the socket stays attached across it.
        connection.socket.send(JSON.stringify({ type: "heartbeat" }));
        await waitFor(() => connection.received.filter((message) => message.type === "heartbeat").length >= 3);
    });

    it("relays a transcript the session appends", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));
        await waitFor(() => connection.received.length === 1);

        runtimeOf(target, fixture.id).session.setSessionName("named");

        await waitFor(() => connection.received.some((message) => message.type === "session:transcript"));
        const transcript = messageOf(connection.received, "session:transcript").transcript;

        expect(transcript.mode).toBe("appended");
        expect(transcript.entries).toMatchObject({
            data: [expect.objectContaining({ type: "session_info" })],
            mode: "inline",
        });
    });

    it("relays a state change", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));
        await waitFor(() => connection.received.length === 1);
        const runtime = runtimeOf(target, fixture.id);

        runtime.session.setAutoCompactionEnabled(false);
        // Naming the session appends an entry, which wakes the flush that reports the state.
        runtime.session.setSessionName("named");

        await waitFor(() => connection.received.some((message) => message.type === "session:state"));
        expect(messageOf(connection.received, "session:state").state.autoCompactionEnabled).toBe(false);
    });

    it("relays an extension dialog and its answer", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));
        await waitFor(() => connection.received.length === 1);
        const runtime = runtimeOf(target, fixture.id);

        const answer = runtime.ui.uiContext.confirm("Delete?", "This cannot be undone.");
        await waitFor(() => connection.received.some((message) => message.type === "session:ui-request"));
        const request = messageOf(connection.received, "session:ui-request").request;
        expect(request).toMatchObject({ method: "confirm", title: "Delete?" });

        runtime.ui.respond({ confirmed: true, id: request.id, type: "extension_ui_response" });

        await waitFor(() => connection.received.some((message) => message.type === "session:ui-resolved"));
        expect(messageOf(connection.received, "session:ui-resolved").id).toBe(request.id);
        await expect(answer).resolves.toBe(true);
    });

    it("reports a replacement to the attached client", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));
        await waitFor(() => connection.received.length === 1);
        const runtime = runtimeOf(target, fixture.id);

        const result = await runtime.newSession();

        expect(result.cancelled).toBe(false);
        await waitFor(() => connection.received.some((message) => message.type === "session:replaced"));
        expect(messageOf(connection.received, "session:replaced").sessionId).toBe(runtime.sessionId);
        expect(runtime.sessionId).not.toBe(fixture.id);
    });

    it("closes with sessionNotFound for an id that no file holds", async () => {
        const target = await startApp(createSessionFixture());
        const connection = await connect(target, sessionPath("missing"));

        await expect(connection.closed).resolves.toBe(SESSION_CLOSE_CODE.sessionNotFound);
        expect(connection.received).toEqual([]);
    });

    it("releases a session whose client left before the snapshot", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));

        connection.socket.terminate();

        await waitFor(() =>
            target.facts.some((entry) => entry.facts.attachedClients === 0 && entry.facts.runtimeState === "idle"),
        );
        expect(target.registry.runtimeOf(fixture.id)).toBeUndefined();
    });

    it("creates a session for a new socket", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(
            target,
            buildEndpointUrl(WS_ENDPOINTS.sessionNew, {}, new URLSearchParams({ cwd: fixture.cwd })),
        );

        await waitFor(() => connection.received.length === 1);
        const snapshot = messageOf(connection.received, "session:snapshot").snapshot;

        expect(snapshot.sessionId).not.toBe(fixture.id);
        expect(snapshot.transcript.mode).toBe("full");
        const entries = snapshot.transcript.entries;
        expect(entries.mode).toBe("inline");
        if (entries.mode === "inline") {
            // A fresh session holds no conversation, only the setup entries of binding it.
            expect(entries.data.some((entry) => entry.type === "message")).toBe(false);
        }
        expect(target.registry.runtimeOf(snapshot.sessionId)).toBeDefined();
    });

    it("reports a handshake failure on the socket", async () => {
        const target = await startApp(createSessionFixture());
        const connection = await connect(target, buildEndpointUrl(WS_ENDPOINTS.sessionNew, {}));

        await waitFor(() => connection.received.length === 1);
        expect(connection.received[0]).toMatchObject({
            message: "A session needs a working directory.",
            type: "session:error",
        });
        await expect(connection.closed).resolves.toBe(WS_CLOSE_CODE.normal);
    });

    it("tells a client that its runtime was closed and closes the socket", async () => {
        const fixture = createSessionFixture();
        const target = await startApp(fixture);
        const connection = await connect(target, sessionPath(fixture.id));
        await waitFor(() => connection.received.length === 1);
        const runtime = runtimeOf(target, fixture.id);

        await runtime.dispose();

        await expect(connection.closed).resolves.toBe(SESSION_CLOSE_CODE.sessionClosed);
        expect(messageOf(connection.received, "session:error")).toEqual({
            message: "The session was closed.",
            type: "session:error",
        });
    });
});
