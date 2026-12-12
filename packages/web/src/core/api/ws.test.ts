import type { WsServerMessage } from "@pie/protocol";

import { WS_AUTH_TOKEN_PROTOCOL_PREFIX, WS_HEARTBEAT_TIMEOUT_CLOSE_CODE, WS_SUBPROTOCOL } from "@pie/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WsRequestError } from "./errors";
import { createWsClient, type WsConnectionStatus, type WsSocketLike } from "./ws";

interface MockSocket extends WsSocketLike {
    readonly closedWith: Array<{ readonly code?: number | undefined; readonly reason?: string | undefined }>;
    emitClose(code?: number, reason?: string): void;
    emitMessage(message: WsServerMessage): void;
    emitOpen(): void;
    readonly protocols: readonly string[];
    readonly sent: string[];
    readonly url: string;
}

function createMockSocketFactory() {
    const sockets: MockSocket[] = [];
    const factory = (url: string, protocols: readonly string[]): WsSocketLike => {
        let readyState = 0;
        const sent: string[] = [];
        const closedWith: Array<{ readonly code?: number | undefined; readonly reason?: string | undefined }> = [];
        const socket: MockSocket = {
            close(code, reason) {
                closedWith.push({ code, reason });
                if (readyState !== 3) {
                    readyState = 3;
                    socket.onclose?.({ code: code ?? 1000, reason: reason ?? "" });
                }
            },
            closedWith,
            emitClose(code = 1006, reason = "") {
                readyState = 3;
                socket.onclose?.({ code, reason });
            },
            emitMessage(message) {
                socket.onmessage?.({ data: JSON.stringify(message) });
            },
            emitOpen() {
                readyState = 1;
                socket.onopen?.({});
            },
            onclose: null,
            onerror: null,
            onmessage: null,
            onopen: null,
            protocols,
            get readyState() {
                return readyState;
            },
            send(data) {
                sent.push(data);
            },
            sent,
            url,
        };
        sockets.push(socket);
        return socket;
    };
    return { factory, sockets };
}

/** A valid `session:transcript` frame; entries are opaque on the wire, so one minimal entry is enough. */
const TRANSCRIPT_FRAME = {
    sessionId: "s1",
    transcript: {
        entries: { data: [{ id: "e1", type: "message" }], mode: "inline" },
        entriesVersion: "3:1.7.0",
        leafId: "e1",
        mode: "appended",
    },
    type: "session:transcript",
};

describe("createWsClient", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("passes subprotocol token on connect and omits it when unauthenticated", () => {
        let token: string | undefined = "secret-tok";
        const mock = createMockSocketFactory();
        const client = createWsClient({
            createSocket: mock.factory,
            getToken: () => token,
            getWsUrl: () => "ws://localhost:3000/ws",
        });

        client.connect();
        expect(mock.sockets[0]?.protocols).toEqual([WS_SUBPROTOCOL, `${WS_AUTH_TOKEN_PROTOCOL_PREFIX}secret-tok`]);

        client.disconnect();
        token = undefined;
        client.connect();
        expect(mock.sockets[1]?.protocols).toEqual([WS_SUBPROTOCOL]);
    });

    it("sends heartbeats, reconnects on silence timeout with backoff, and resets backoff after open", () => {
        vi.useFakeTimers();
        const mock = createMockSocketFactory();
        const statuses: WsConnectionStatus[] = [];

        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
            heartbeatIntervalMs: 100,
            heartbeatTimeoutMs: 250,
            onStatusChange: (status) => statuses.push(status),
            reconnectBaseDelayMs: 50,
            reconnectMaxDelayMs: 200,
        });

        client.connect();
        expect(statuses).toEqual(["connecting"]);
        mock.sockets[0]!.emitOpen();
        expect(statuses).toEqual(["connecting", "open"]);

        vi.advanceTimersByTime(100);
        expect(mock.sockets[0]!.sent).toEqual([JSON.stringify({ type: "heartbeat" })]);

        // Any inbound frame resets the silence timeout.
        vi.advanceTimersByTime(140);
        mock.sockets[0]!.emitMessage({ type: "heartbeat" });
        vi.advanceTimersByTime(150);
        expect(mock.sockets).toHaveLength(1);

        // Silence past 250ms closes the socket and enters backoff reconnect.
        vi.advanceTimersByTime(100);
        expect(mock.sockets[0]!.closedWith).toEqual([
            { code: WS_HEARTBEAT_TIMEOUT_CLOSE_CODE, reason: "Heartbeat timeout" },
        ]);
        expect(client.getStatus()).toBe("reconnecting");

        vi.advanceTimersByTime(49);
        expect(mock.sockets).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(mock.sockets).toHaveLength(2);
        expect(client.getStatus()).toBe("connecting");

        // Failing before open doubles the next reconnect delay (100ms).
        mock.sockets[1]!.emitClose(1006);
        vi.advanceTimersByTime(99);
        expect(mock.sockets).toHaveLength(2);
        vi.advanceTimersByTime(1);
        expect(mock.sockets).toHaveLength(3);

        // Opening resets the backoff back to 50ms on a later disconnect.
        mock.sockets[2]!.emitOpen();
        mock.sockets[2]!.emitClose(1006);
        vi.advanceTimersByTime(50);
        expect(mock.sockets).toHaveLength(4);

        client.disconnect();
        expect(client.getStatus()).toBe("closed");
    });

    it("reconnects on half-open heartbeat timeout even if socket.close never fires onclose", () => {
        vi.useFakeTimers();
        const closeMock = vi.fn();
        let socketCount = 0;

        const client = createWsClient({
            createSocket: () => {
                socketCount += 1;
                const socket: WsSocketLike = {
                    close: closeMock,
                    onclose: null,
                    onerror: null,
                    onmessage: null,
                    onopen: null,
                    readyState: 1,
                    send: vi.fn(),
                };
                if (socketCount === 1) {
                    queueMicrotask(() => socket.onopen?.({}));
                }
                return socket;
            },
            getWsUrl: () => "ws://localhost:3000/ws",
            heartbeatIntervalMs: 100,
            heartbeatTimeoutMs: 250,
            reconnectBaseDelayMs: 50,
        });

        client.connect();
        return Promise.resolve().then(() => {
            expect(client.getStatus()).toBe("open");
            vi.advanceTimersByTime(250);
            expect(closeMock).toHaveBeenCalledTimes(1);
            expect(client.getStatus()).toBe("reconnecting");

            vi.advanceTimersByTime(50);
            expect(socketCount).toBe(2);
            client.disconnect();
        });
    });

    it("recovers from synchronous socket constructor throws, ignores non-object frames, and reports handshake failures", () => {
        const handshakeFailures = vi.fn();
        const pushed: unknown[] = [];
        const mock = createMockSocketFactory();
        let failNextSocket = true;

        const client = createWsClient({
            createSocket: (url, protocols) => {
                if (failNextSocket) {
                    failNextSocket = false;
                    throw new DOMException("Mixed content", "SecurityError");
                }
                return mock.factory(url, protocols);
            },
            getWsUrl: () => "ws://localhost:3000/ws",
            onHandshakeFailure: handshakeFailures,
            onMessage: (message) => pushed.push(message),
        });

        expect(() => client.connect()).toThrow("Mixed content");
        expect(client.getStatus()).toBe("closed");

        client.connect();
        expect(client.getStatus()).toBe("connecting");
        mock.sockets[0]!.emitClose(1006);
        expect(handshakeFailures).toHaveBeenCalledTimes(1);

        client.connect();
        mock.sockets[1]!.emitOpen();
        mock.sockets[1]!.onmessage?.({ data: "null" });
        mock.sockets[1]!.onmessage?.({ data: "123" });
        expect(pushed).toEqual([]);

        client.disconnect();
    });

    it("forwards a frame that matches the protocol schema", () => {
        const mock = createMockSocketFactory();
        const pushed: unknown[] = [];
        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
            onMessage: (message) => pushed.push(message),
        });

        client.connect();
        mock.sockets[0]!.emitOpen();
        mock.sockets[0]!.onmessage?.({ data: JSON.stringify(TRANSCRIPT_FRAME) });

        expect(pushed).toEqual([TRANSCRIPT_FRAME]);
        client.disconnect();
    });

    it("ignores a frame with an object that has no type", () => {
        const mock = createMockSocketFactory();
        const pushed: unknown[] = [];
        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
            onMessage: (message) => pushed.push(message),
        });

        client.connect();
        mock.sockets[0]!.emitOpen();
        mock.sockets[0]!.onmessage?.({ data: "{}" });

        expect(pushed).toEqual([]);
        client.disconnect();
    });

    it("ignores a frame with a known type but a missing required field", () => {
        const mock = createMockSocketFactory();
        const pushed: unknown[] = [];
        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
            onMessage: (message) => pushed.push(message),
        });

        client.connect();
        mock.sockets[0]!.emitOpen();
        mock.sockets[0]!.onmessage?.({ data: JSON.stringify({ sessionId: "s1", type: "session:transcript" }) });

        expect(pushed).toEqual([]);
        client.disconnect();
    });

    it("ignores a frame with a known type and an unknown property", () => {
        const mock = createMockSocketFactory();
        const pushed: unknown[] = [];
        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
            onMessage: (message) => pushed.push(message),
        });

        client.connect();
        mock.sockets[0]!.emitOpen();
        mock.sockets[0]!.onmessage?.({
            data: JSON.stringify({ extra: true, message: "Closed", sessionId: "s1", type: "session:closed" }),
        });

        expect(pushed).toEqual([]);
        client.disconnect();
    });

    it("keeps a request pending when its response frame does not match the protocol schema", async () => {
        const mock = createMockSocketFactory();
        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
        });

        client.connect();
        mock.sockets[0]!.emitOpen();
        const request = client.request({ sessionId: "s1", type: "session:detach" });
        const { requestId } = JSON.parse(mock.sockets[0]!.sent[0]!) as { requestId: string };
        mock.sockets[0]!.onmessage?.({ data: JSON.stringify({ requestId, type: "session:detached" }) });
        client.disconnect();

        // The invalid frame did not settle the request, so only the disconnect can reject it.
        await expect(request).rejects.toMatchObject({ code: "disconnected" });
    });

    it("correlates requestId responses, ws:error frames, timeouts, and disconnects", async () => {
        vi.useFakeTimers();
        const mock = createMockSocketFactory();
        const pushed: unknown[] = [];

        const client = createWsClient({
            createSocket: mock.factory,
            getWsUrl: () => "ws://localhost:3000/ws",
            onMessage: (message) => pushed.push(message),
            requestTimeoutMs: 500,
        });

        await expect(client.request({ sessionId: "s1", type: "session:detach" })).rejects.toMatchObject({
            code: "disconnected",
        });

        client.connect();
        mock.sockets[0]!.emitOpen();

        // Successful RPC
        const detachPromise = client.request({ sessionId: "s1", type: "session:detach" });
        const sentDetach = JSON.parse(mock.sockets[0]!.sent[0]!) as { requestId: string };
        mock.sockets[0]!.emitMessage({
            requestId: sentDetach.requestId,
            sessionId: "s1",
            type: "session:detached",
        });
        await expect(detachPromise).resolves.toEqual({
            requestId: sentDetach.requestId,
            sessionId: "s1",
            type: "session:detached",
        });

        // Correlated ws:error rejects only the matching request instead of going to onMessage
        const missingPromise = client.request({ sessionId: "missing", type: "session:attach" });
        const sentAttach = JSON.parse(mock.sockets[0]!.sent[1]!) as { requestId: string };
        mock.sockets[0]!.emitMessage({
            code: "not_found",
            message: "Session not found.",
            requestId: sentAttach.requestId,
            type: "ws:error",
        });
        await expect(missingPromise).rejects.toBeInstanceOf(WsRequestError);
        await expect(missingPromise).rejects.toMatchObject({ code: "not_found", requestId: sentAttach.requestId });
        expect(pushed).toEqual([]);

        // Request timeout
        const timeoutPromise = client.request({ cwd: "/tmp", type: "session:create" });
        vi.advanceTimersByTime(500);
        await expect(timeoutPromise).rejects.toMatchObject({ code: "timeout" });

        // Disconnect rejects in-flight requests and cancels timers
        const pendingPromise = client.request({ sessionId: "s2", type: "session:detach" });
        client.disconnect();
        await expect(pendingPromise).rejects.toMatchObject({ code: "disconnected" });
    });
});
