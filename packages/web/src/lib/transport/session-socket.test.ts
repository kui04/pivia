import {
    EMPTY_SESSION_UI_STATE,
    SESSION_CLOSE_CODE,
    type SessionRpcServerMessage,
    type SessionSyncFrame,
    type SessionWsServerMessage,
} from "@pivia/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeWebSocket } from "@/test/fake-socket";
import { ev, sessionEpoch, sessionSeq, sid } from "@/test/ids";

import { buildSessionSocketUrl, SessionCommandError, SessionSocket, SessionSocketClosedError } from "./session-socket";

const SESSION_1 = sid("session-1");
const RUNTIME_1 = sessionEpoch("runtime-1");
const V152 = ev("3:1.5.2");

function openSocket(options: Partial<ConstructorParameters<typeof SessionSocket>[0]> = {}): {
    instance: FakeWebSocket;
    socket: SessionSocket;
} {
    const socket = new SessionSocket({
        sessionId: SESSION_1,
        url: "ws://example.test/ws/sessions/session-1",
        WebSocket: FakeWebSocket,
        ...options,
    });
    socket.connect();
    const instance = FakeWebSocket.instances.at(-1);
    if (instance === undefined) {
        throw new Error("The socket did not connect");
    }
    return { instance, socket };
}

function parseSent(instance: FakeWebSocket, index: number): Record<string, unknown> {
    const sent = instance.sent[index];
    if (sent === undefined) {
        throw new Error(`No message was sent at index ${String(index)}`);
    }
    return JSON.parse(sent) as Record<string, unknown>;
}

beforeEach(() => {
    FakeWebSocket.reset();
});

describe("buildSessionSocketUrl", () => {
    it("maps the page origin to ws or wss", () => {
        expect(buildSessionSocketUrl(sid("s1"), undefined, "https://example.test/workspace")).toBe(
            "wss://example.test/ws/sessions/s1",
        );
        expect(buildSessionSocketUrl(sid("s1"), undefined, "http://example.test/workspace")).toBe(
            "ws://example.test/ws/sessions/s1",
        );
    });

    it("encodes the session id and appends cursor and hint", () => {
        expect(
            buildSessionSocketUrl(
                sid("session.1_a-b"),
                {
                    cursor: { epoch: sessionEpoch("runtime-1"), seq: sessionSeq(12) },
                    hint: { afterCount: 3, afterEntryId: "e3", entriesVersion: V152 },
                },
                "http://127.0.0.1:3141/workspace?x=1#top",
            ),
        ).toBe(
            "ws://127.0.0.1:3141/ws/sessions/session.1_a-b?epoch=runtime-1&afterSeq=12&entriesVersion=3%3A1.5.2&afterCount=3&afterEntryId=e3",
        );
    });
});

describe("SessionSocket", () => {
    it("connects to an injected URL and reports open", () => {
        const onOpen = vi.fn();
        const { instance } = openSocket({ onOpen, url: "ws://example.test/custom" });

        expect(instance.url).toBe("ws://example.test/custom");
        expect(onOpen).not.toHaveBeenCalled();

        instance.open();

        expect(onOpen).toHaveBeenCalledOnce();
    });

    it("adds a command id, wraps rpc:command, and resolves the matching successful response", async () => {
        const { instance, socket } = openSocket();
        instance.open();

        const response = socket.sendCommand({ type: "abort" });
        const envelope = parseSent(instance, 0);
        const sentCommand = envelope["command"] as Record<string, unknown>;

        expect(envelope["type"]).toBe("rpc:command");
        expect(sentCommand["type"]).toBe("abort");
        expect(typeof sentCommand["id"]).toBe("string");

        instance.receive({
            command: "abort",
            id: String(sentCommand["id"]),
            success: true,
            type: "rpc:response",
        });

        await expect(response).resolves.toMatchObject({ command: "abort", success: true, type: "rpc:response" });
    });

    it("reuses a caller-provided id and rejects a failed response", async () => {
        const { instance, socket } = openSocket();
        instance.open();

        const response = socket.sendCommand({ id: "my-command", type: "clear_queue" });
        const envelope = parseSent(instance, 0);
        const sentCommand = envelope["command"] as Record<string, unknown>;
        expect(sentCommand["id"]).toBe("my-command");

        instance.receive({
            command: "clear_queue",
            error: "The queue is locked.",
            id: "my-command",
            success: false,
            type: "rpc:response",
        });

        await expect(response).rejects.toBeInstanceOf(SessionCommandError);
        await expect(response).rejects.toMatchObject({
            command: "clear_queue",
            message: "The queue is locked.",
        });
    });

    it("rejects a command when a protocol error carries its id", async () => {
        const { instance, socket } = openSocket();
        instance.open();

        const response = socket.sendCommand({ id: "prompt-1", message: "hello", type: "prompt" });
        instance.receive({ code: "invalid_request", id: "prompt-1", message: "Invalid command.", type: "rpc:error" });

        await expect(response).rejects.toMatchObject({
            code: "invalid_request",
            command: "prompt",
            message: "Invalid command.",
        });
    });

    it("sends an extension UI response wrapped in rpc:ui_response out of band", () => {
        const { instance, socket } = openSocket();
        instance.open();

        socket.sendUiResponse({ confirmed: true, id: "dialog-1", type: "extension_ui_response" });

        expect(parseSent(instance, 0)).toEqual({
            response: {
                confirmed: true,
                id: "dialog-1",
                type: "extension_ui_response",
            },
            type: "rpc:ui_response",
        });
        expect(instance.sent).toHaveLength(1);
    });

    it("queues commands before open and flushes them in order", async () => {
        const { instance, socket } = openSocket();

        const first = socket.sendCommand({ id: "first", type: "abort" });
        const second = socket.sendCommand({ id: "second", type: "clear_queue" });
        expect(instance.sent).toHaveLength(0);

        instance.open();

        expect(instance.sent).toHaveLength(2);
        expect((parseSent(instance, 0)["command"] as Record<string, unknown>)["id"]).toBe("first");
        expect((parseSent(instance, 1)["command"] as Record<string, unknown>)["id"]).toBe("second");

        instance.receive({ command: "abort", id: "first", success: true, type: "rpc:response" });
        instance.receive({ command: "clear_queue", id: "second", success: true, type: "rpc:response" });

        await expect(first).resolves.toMatchObject({ command: "abort" });
        await expect(second).resolves.toMatchObject({ command: "clear_queue" });
    });

    it("rejects pending commands and notifies once on an explicit close", async () => {
        const onClose = vi.fn();
        const { instance, socket } = openSocket({ onClose });
        instance.open();

        const pending = socket.sendCommand({ type: "abort" });
        socket.close();

        await expect(pending).rejects.toBeInstanceOf(SessionSocketClosedError);
        await expect(pending).rejects.toMatchObject({ classification: "client" });
        expect(onClose).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledWith({
            classification: "client",
            code: 1000,
            reason: "Client closed",
            wasClean: true,
        });
        expect(instance.closeCalls).toEqual([{ code: 1000, reason: "Client closed" }]);

        instance.serverClose(SESSION_CLOSE_CODE.goingAway, "Server going away");
        expect(onClose).toHaveBeenCalledOnce();
    });

    it.each([
        [SESSION_CLOSE_CODE.goingAway, "disconnected"],
        [SESSION_CLOSE_CODE.sessionClosed, "session"],
        [SESSION_CLOSE_CODE.sessionNotFound, "session"],
        [SESSION_CLOSE_CODE.slowConsumer, "slow-consumer"],
        [1006, "disconnected"],
    ] as const)("classifies server close code %i as %s", (code, classification) => {
        const onClose = vi.fn();
        const { instance } = openSocket({ onClose });
        instance.open();

        instance.serverClose(code, "closed");

        expect(onClose).toHaveBeenCalledWith({
            classification,
            code,
            reason: "closed",
            wasClean: false,
        });
    });

    it("delivers sync frames and unmatched rpc errors to callbacks", () => {
        const onSyncFrame = vi.fn<(frame: SessionSyncFrame) => void>();
        const onRpcError = vi.fn<(error: Extract<SessionRpcServerMessage, { type: "rpc:error" }>) => void>();
        const { instance } = openSocket({ onRpcError, onSyncFrame });
        instance.open();

        const state = {
            autoCompactionEnabled: false,
            contextUsage: null,
            cwd: "/tmp",
            followUpMessages: [],
            followUpMode: "one-at-a-time" as const,
            isCompacting: false,
            isStreaming: false,
            messageCount: 0,
            model: null,
            name: null,
            routedModel: null,
            sessionId: SESSION_1,
            steeringMessages: [],
            steeringMode: "one-at-a-time" as const,
            thinkingLevel: "off" as const,
        };

        const messages: SessionWsServerMessage[] = [
            {
                cursor: { epoch: RUNTIME_1, seq: sessionSeq(0) },
                snapshot: {
                    baseEntryCount: 0,
                    entries: { data: [], mode: "inline" },
                    entriesVersion: V152,
                    liveMessage: null,
                    pendingUiRequests: [],
                    state,
                    uiState: EMPTY_SESSION_UI_STATE,
                },
                type: "sync:snapshot",
            },
            {
                cursor: { epoch: RUNTIME_1, seq: sessionSeq(0) },
                deltas: [],
                fromSeq: sessionSeq(0),
                type: "sync:replay",
            },
            {
                cursor: { epoch: RUNTIME_1, seq: sessionSeq(1) },
                delta: { event: { type: "agent_start" }, kind: "agent_event" },
                type: "sync:delta",
            },
            {
                cursor: { epoch: RUNTIME_1, seq: sessionSeq(2) },
                delta: {
                    kind: "ui_request",
                    request: {
                        id: "dialog",
                        message: "Confirm",
                        method: "confirm",
                        title: "Continue?",
                        type: "extension_ui_request",
                    },
                },
                type: "sync:delta",
            },
            {
                cursor: { epoch: RUNTIME_1, seq: sessionSeq(3) },
                delta: { kind: "ui_resolved", requestId: "dialog" },
                type: "sync:delta",
            },
            {
                cursor: { epoch: RUNTIME_1, seq: sessionSeq(4) },
                delta: {
                    error: "boom",
                    event: "tool_call",
                    extensionPath: "/ext.js",
                    kind: "extension_error",
                },
                type: "sync:delta",
            },
            { reason: "gap", type: "sync:resync" },
            { code: "invalid_json", message: "Failed to parse command JSON.", type: "rpc:error" },
        ];

        for (const message of messages) {
            instance.receive(message);
        }

        expect(onSyncFrame).toHaveBeenCalledTimes(messages.length - 1);
        expect(onRpcError).toHaveBeenCalledOnce();
        expect(onRpcError).toHaveBeenCalledWith({
            code: "invalid_json",
            message: "Failed to parse command JSON.",
            type: "rpc:error",
        });
    });

    it("ignores malformed JSON and responses without a pending command", () => {
        const onRpcError = vi.fn<(error: Extract<SessionRpcServerMessage, { type: "rpc:error" }>) => void>();
        const { instance } = openSocket({ onRpcError });
        instance.open();

        instance.onmessage?.({ data: "not json" } as MessageEvent);
        instance.onmessage?.({ data: JSON.stringify({ type: "unknown_message" }) } as MessageEvent);
        instance.onmessage?.({
            data: JSON.stringify({
                cursor: { epoch: "rt", seq: 0 },
                delta: { kind: "ui_resolved", requestId: "x" },
                type: "sync:delta",
            }),
        } as MessageEvent);
        instance.receive({ command: "abort", success: true, type: "rpc:response" });
        instance.receive({ code: "unknown", message: "No id.", type: "rpc:error" });

        expect(onRpcError).toHaveBeenCalledOnce();
        expect(onRpcError).toHaveBeenCalledWith({ code: "unknown", message: "No id.", type: "rpc:error" });
    });

    it("rejects new commands after a server close", async () => {
        const { instance, socket } = openSocket();
        instance.open();
        instance.serverClose(SESSION_CLOSE_CODE.sessionClosed, "Session closed");

        await expect(socket.sendCommand({ type: "abort" })).rejects.toMatchObject({
            classification: "session",
        });
        expect(() => {
            socket.sendUiResponse({ cancelled: true, id: "dialog", type: "extension_ui_response" });
        }).toThrow(SessionSocketClosedError);
    });
});
