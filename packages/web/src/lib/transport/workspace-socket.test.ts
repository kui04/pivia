import type { WorkspaceWsServerMessage } from "@pivia/protocol";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeWebSocket } from "@/test/fake-socket";
import { catalogEpoch, catalogSeq, sid } from "@/test/ids";

import { buildWorkspaceSocketUrl, connectWorkspaceSocket } from "./workspace-socket";

describe("workspace-socket", () => {
    beforeEach(() => {
        FakeWebSocket.reset();
    });

    it("builds ws and wss URLs from page URL and optional handshake", () => {
        expect(buildWorkspaceSocketUrl(undefined, "http://127.0.0.1:3141/workspace/abc")).toBe(
            "ws://127.0.0.1:3141/ws/workspace",
        );
        expect(buildWorkspaceSocketUrl(undefined, "https://pivia.example.com/workspace?x=1#top")).toBe(
            "wss://pivia.example.com/ws/workspace",
        );
        expect(
            buildWorkspaceSocketUrl(
                { cursor: { epoch: catalogEpoch("epoch-1"), seq: catalogSeq(7) } },
                "https://pivia.example.com/workspace",
            ),
        ).toBe("wss://pivia.example.com/ws/workspace?epoch=epoch-1&afterSeq=7");
    });

    it("decodes valid workspace messages and reports protocol errors for malformed frames", () => {
        const received: WorkspaceWsServerMessage[] = [];
        const protocolErrors: string[] = [];
        const onOpen = vi.fn();
        const onClose = vi.fn();

        const handle = connectWorkspaceSocket({
            handlers: {
                onClose,
                onMessage: (message) => {
                    received.push(message);
                },
                onOpen,
                onProtocolError: (reason) => {
                    protocolErrors.push(reason);
                },
            },
            url: "ws://localhost/ws/workspace",
            WebSocket: FakeWebSocket,
        });

        const socket = FakeWebSocket.instances[0];
        if (socket === undefined) {
            throw new Error("expected socket instance");
        }
        expect(socket.url).toBe("ws://localhost/ws/workspace");

        socket.open();
        expect(onOpen).toHaveBeenCalledTimes(1);

        const summary = {
            attachedClients: 0,
            createdAtMs: 1000,
            cwd: "/workspace/repo",
            firstMessage: "hi",
            hasParent: false,
            id: sid("session-1"),
            messageCount: 1,
            modifiedAtMs: 2000,
            name: "One",
            runtimeState: "idle" as const,
        };

        const epoch = catalogEpoch("epoch-1");
        socket.receive({
            cursor: { epoch, seq: 0 },
            snapshot: {
                sessions: [summary],
                updatedAtMs: 3000,
            },
            type: "sync:snapshot",
        });
        socket.receive({
            cursor: { epoch, seq: 1 },
            delta: { item: summary, op: "upsert" },
            type: "sync:delta",
        });
        socket.receive({
            cursor: { epoch, seq: 2 },
            delta: { id: summary.id, op: "patch", patch: { runtimeState: "streaming" } },
            type: "sync:delta",
        });
        socket.receive({
            cursor: { epoch, seq: 3 },
            delta: { id: summary.id, op: "remove" },
            type: "sync:delta",
        });
        socket.receive({
            cursor: { epoch, seq: 4 },
            deltas: [{ payload: { id: summary.id, op: "remove" }, seq: 4 }],
            fromSeq: 3,
            type: "sync:replay",
        });
        socket.receive({ reason: "gap", type: "sync:resync" });

        expect(received).toEqual([
            {
                cursor: { epoch, seq: catalogSeq(0) },
                snapshot: { sessions: [summary], updatedAtMs: 3000 },
                type: "sync:snapshot",
            },
            {
                cursor: { epoch, seq: catalogSeq(1) },
                delta: { item: summary, op: "upsert" },
                type: "sync:delta",
            },
            {
                cursor: { epoch, seq: catalogSeq(2) },
                delta: { id: summary.id, op: "patch", patch: { runtimeState: "streaming" } },
                type: "sync:delta",
            },
            {
                cursor: { epoch, seq: catalogSeq(3) },
                delta: { id: summary.id, op: "remove" },
                type: "sync:delta",
            },
            {
                cursor: { epoch, seq: catalogSeq(4) },
                deltas: [{ payload: { id: summary.id, op: "remove" }, seq: catalogSeq(4) }],
                fromSeq: catalogSeq(3),
                type: "sync:replay",
            },
            { reason: "gap", type: "sync:resync" },
        ]);

        socket.receiveRaw(new ArrayBuffer(4));
        socket.receiveRaw("{bad json");
        socket.receive({ sessionId: "../invalid", type: "session_removed" });

        expect(received).toHaveLength(6);
        expect(protocolErrors).toHaveLength(3);

        socket.serverClose(1006, "Lost", false);
        expect(onClose).toHaveBeenCalledWith({ code: 1006, reason: "Lost", wasClean: false });

        // Closing after remote close is a no-op.
        handle.close(1000, "Done");
        expect(socket.closeCalls).toEqual([]);
    });

    it("closes cleanly without invoking onClose after explicit client close", () => {
        const onClose = vi.fn();
        const handle = connectWorkspaceSocket({
            handlers: {
                onClose,
                onMessage: () => {},
            },
            url: "ws://localhost/ws/workspace",
            WebSocket: FakeWebSocket,
        });

        const socket = FakeWebSocket.instances[0];
        if (socket === undefined) {
            throw new Error("expected socket instance");
        }

        handle.close(1000, "Workspace closed");
        handle.close(1000, "Workspace closed");
        socket.serverClose(1000, "Workspace closed", true);

        expect(socket.closeCalls).toEqual([{ code: 1000, reason: "Workspace closed" }]);
        expect(onClose).not.toHaveBeenCalled();
    });
});
