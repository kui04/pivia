import { describe, expect, it } from "vitest";

import { createSender, MAX_WS_BUFFERED_BYTES, WS_PAUSE_BYTES, WS_READY_STATE_OPEN } from "./socket.ts";

interface FakeSocket {
    bufferedAmount: number;
    close(code?: number, reason?: string): void;
    readonly closes: Array<{ code: number | undefined; reason: string | undefined }>;
    readyState: number;
    send(data: string): void;
    readonly sent: string[];
    terminate(): void;
    terminations: number;
}

function createFakeSocket(): FakeSocket {
    const socket: FakeSocket = {
        bufferedAmount: 0,
        close: (code, reason) => {
            socket.readyState = 2;
            socket.closes.push({ code, reason });
        },
        closes: [],
        readyState: WS_READY_STATE_OPEN,
        send: (data) => {
            socket.sent.push(data);
        },
        sent: [],
        terminate: () => {
            socket.readyState = 3;
            socket.terminations += 1;
        },
        terminations: 0,
    };
    return socket;
}

describe("createSender", () => {
    it("writes one JSON frame per message", () => {
        const socket = createFakeSocket();
        const sender = createSender(socket, () => {});

        sender.send({ id: "a", type: "catalog:remove" });

        expect(socket.sent.map((frame) => JSON.parse(frame) as unknown)).toEqual([{ id: "a", type: "catalog:remove" }]);
    });

    it("writes nothing to a socket that is no longer open", () => {
        const socket = createFakeSocket();
        socket.readyState = 2;
        const sender = createSender(socket, () => {});

        sender.send({ id: "a", type: "catalog:remove" });

        expect(socket.sent).toEqual([]);
    });

    it("reports a backlog past the pause mark as not writable", () => {
        const socket = createFakeSocket();
        const sender = createSender(socket, () => {});

        socket.bufferedAmount = WS_PAUSE_BYTES - 1;
        expect(sender.writable).toBe(true);

        socket.bufferedAmount = WS_PAUSE_BYTES;
        expect(sender.writable).toBe(false);
    });

    it("reports a closed socket as not writable", () => {
        const socket = createFakeSocket();
        const sender = createSender(socket, () => {});
        socket.readyState = 2;

        expect(sender.writable).toBe(false);
    });

    it("drops a client whose backlog passes the limit instead of growing the heap", () => {
        const socket = createFakeSocket();
        const slow: number[] = [];
        socket.bufferedAmount = MAX_WS_BUFFERED_BYTES + 1;
        const sender = createSender(socket, (bufferedBytes) => {
            slow.push(bufferedBytes);
        });

        sender.send({ id: "a", type: "catalog:remove" });
        // A second message finds the socket closing and is dropped without another close.
        sender.send({ id: "b", type: "catalog:remove" });

        expect(socket.sent).toEqual([]);
        expect(socket.closes).toEqual([{ code: 1013, reason: "Slow consumer" }]);
        // A peer that stopped reading never reads the close frame, so the socket is released at once.
        expect(socket.terminations).toBe(1);
        expect(slow).toEqual([MAX_WS_BUFFERED_BYTES + 1]);
    });

    it("keeps writing while the backlog still fits", () => {
        const socket = createFakeSocket();
        socket.bufferedAmount = MAX_WS_BUFFERED_BYTES;
        const sender = createSender(socket, () => {});

        sender.send({ id: "a", type: "catalog:remove" });

        expect(socket.sent).toHaveLength(1);
        expect(socket.closes).toEqual([]);
    });
});
