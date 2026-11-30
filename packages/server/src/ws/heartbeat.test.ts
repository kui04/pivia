import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HeartbeatSocket } from "./heartbeat.ts";

import { createHeartbeat, DEFAULT_WS_HEARTBEAT_INTERVAL_MS } from "./heartbeat.ts";

interface FakeSocket extends Omit<HeartbeatSocket, "readyState"> {
    pings: number;
    readyState: number;
    terminated: boolean;
}

function createFakeSocket(): FakeSocket {
    const socket: FakeSocket = {
        ping: () => {
            socket.pings += 1;
        },
        pings: 0,
        readyState: 1,
        terminate: () => {
            socket.terminated = true;
        },
        terminated: false,
    };
    return socket;
}

describe("createHeartbeat", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("pings every tracked socket once per interval", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000 });
        const socket = createFakeSocket();

        heartbeat.track(socket);
        vi.advanceTimersByTime(1000);
        heartbeat.markAlive(socket);
        vi.advanceTimersByTime(1000);

        expect(socket.pings).toBe(2);
        expect(socket.terminated).toBe(false);
        heartbeat.dispose();
    });

    it("terminates a socket that misses a pong", () => {
        const stale: HeartbeatSocket[] = [];
        const heartbeat = createHeartbeat({
            intervalMs: 1000,
            onStale: (socket) => {
                stale.push(socket);
            },
        });
        const socket = createFakeSocket();

        heartbeat.track(socket);
        vi.advanceTimersByTime(1000);
        vi.advanceTimersByTime(1000);

        expect(socket.terminated).toBe(true);
        expect(stale).toEqual([socket]);
        expect(heartbeat.size).toBe(0);
        heartbeat.dispose();
    });

    it("keeps a socket that answers each ping", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000 });
        const socket = createFakeSocket();
        heartbeat.track(socket);

        vi.advanceTimersByTime(1000);
        heartbeat.markAlive(socket);
        vi.advanceTimersByTime(1000);
        heartbeat.markAlive(socket);
        vi.advanceTimersByTime(1000);

        expect(socket.terminated).toBe(false);
        expect(socket.pings).toBe(3);
        heartbeat.dispose();
    });

    it("forgets a socket that closed or was untracked", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000 });
        const closed = createFakeSocket();
        const untracked = createFakeSocket();
        heartbeat.track(closed);
        heartbeat.track(untracked);

        closed.readyState = 3;
        heartbeat.untrack(untracked);
        vi.advanceTimersByTime(1000);

        expect(heartbeat.size).toBe(0);
        expect(closed.pings).toBe(0);
        expect(untracked.pings).toBe(0);
        heartbeat.dispose();
    });

    it("stops pinging after dispose", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000 });
        const socket = createFakeSocket();
        heartbeat.track(socket);

        heartbeat.dispose();
        vi.advanceTimersByTime(5000);

        expect(socket.pings).toBe(0);
    });

    it("tracks nothing when the interval is disabled", () => {
        const heartbeat = createHeartbeat({ intervalMs: 0 });
        const socket = createFakeSocket();

        heartbeat.track(socket);
        vi.advanceTimersByTime(DEFAULT_WS_HEARTBEAT_INTERVAL_MS);

        expect(heartbeat.size).toBe(0);
        expect(socket.pings).toBe(0);
    });

    it("rejects an interval that is not a non-negative number", () => {
        expect(() => createHeartbeat({ intervalMs: -1 })).toThrow("non-negative");
        expect(() => createHeartbeat({ intervalMs: Number.NaN })).toThrow("non-negative");
    });
});
