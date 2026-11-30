import { WS_HEARTBEAT_INTERVAL_MS, WS_HEARTBEAT_RELEASE_TIMEOUT_MS } from "@pivia/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HeartbeatSocket } from "./heartbeat.ts";

import { createHeartbeat } from "./heartbeat.ts";

interface FakeSocket extends HeartbeatSocket {
    readyState: number;
    terminated: boolean;
}

function createFakeSocket(): FakeSocket {
    const socket: FakeSocket = {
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

    it("sends the application heartbeat on every tick", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000, timeoutMs: 3000 });
        const socket = createFakeSocket();
        let beats = 0;

        heartbeat.track(socket, () => {
            beats += 1;
        });
        vi.advanceTimersByTime(3000);

        expect(beats).toBe(3);
        expect(socket.terminated).toBe(false);
        heartbeat.dispose();
    });

    it("terminates a socket that stays silent past its timeout", () => {
        const stale: HeartbeatSocket[] = [];
        const heartbeat = createHeartbeat({
            intervalMs: 1000,
            onStale: (socket) => {
                stale.push(socket);
            },
            timeoutMs: 3000,
        });
        const socket = createFakeSocket();

        heartbeat.track(socket);
        // Three ticks stay inside the timeout, so the socket still receives heartbeats.
        vi.advanceTimersByTime(3000);
        expect(socket.terminated).toBe(false);

        vi.advanceTimersByTime(1000);

        expect(socket.terminated).toBe(true);
        expect(stale).toEqual([socket]);
        expect(heartbeat.size).toBe(0);
        heartbeat.dispose();
    });

    it("keeps a socket whose client answers on every tick", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000, timeoutMs: 2000 });
        const socket = createFakeSocket();
        let beats = 0;
        heartbeat.track(socket, () => {
            beats += 1;
        });

        for (let tick = 0; tick < 6; tick += 1) {
            vi.advanceTimersByTime(1000);
            heartbeat.markAlive(socket);
        }

        expect(socket.terminated).toBe(false);
        expect(beats).toBe(6);
        heartbeat.dispose();
    });

    it("forgets a socket that closed or was untracked", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000, timeoutMs: 2000 });
        const closed = createFakeSocket();
        const untracked = createFakeSocket();
        heartbeat.track(closed);
        heartbeat.track(untracked);

        closed.readyState = 3;
        heartbeat.untrack(untracked);
        vi.advanceTimersByTime(1000);

        expect(heartbeat.size).toBe(0);
        expect(closed.terminated).toBe(false);
    });

    it("stops beating after dispose", () => {
        const heartbeat = createHeartbeat({ intervalMs: 1000, timeoutMs: 2000 });
        const socket = createFakeSocket();
        let beats = 0;
        heartbeat.track(socket, () => {
            beats += 1;
        });

        heartbeat.dispose();
        vi.advanceTimersByTime(5000);

        expect(beats).toBe(0);
    });

    it("tracks nothing when the interval is disabled", () => {
        const heartbeat = createHeartbeat({ intervalMs: 0, timeoutMs: 1000 });
        const socket = createFakeSocket();
        let beats = 0;

        heartbeat.track(socket, () => {
            beats += 1;
        });
        vi.advanceTimersByTime(WS_HEARTBEAT_INTERVAL_MS);

        expect(heartbeat.size).toBe(0);
        expect(beats).toBe(0);
    });

    it("terminates a silent socket one tick after the release timeout", () => {
        const heartbeat = createHeartbeat({
            intervalMs: WS_HEARTBEAT_INTERVAL_MS,
            timeoutMs: WS_HEARTBEAT_RELEASE_TIMEOUT_MS,
        });
        const socket = createFakeSocket();
        heartbeat.track(socket);

        vi.advanceTimersByTime(WS_HEARTBEAT_RELEASE_TIMEOUT_MS);
        expect(socket.terminated).toBe(false);

        vi.advanceTimersByTime(WS_HEARTBEAT_INTERVAL_MS);
        expect(socket.terminated).toBe(true);
        heartbeat.dispose();
    });

    it("keeps checking the remaining sockets when onStale throws", () => {
        const heartbeat = createHeartbeat({
            intervalMs: 1000,
            onStale: () => {
                throw new Error("the caller's onStale is broken");
            },
            timeoutMs: 1000,
        });
        const stale = createFakeSocket();
        const alive = createFakeSocket();
        let beats = 0;
        heartbeat.track(stale);
        heartbeat.track(alive, () => {
            beats += 1;
        });

        vi.advanceTimersByTime(1000);
        heartbeat.markAlive(alive);
        vi.advanceTimersByTime(1000);

        // The throwing callback belongs to the first socket; the second one still receives its beat.
        expect(stale.terminated).toBe(true);
        expect(alive.terminated).toBe(false);
        expect(beats).toBe(2);
        heartbeat.dispose();
    });

    it("keeps checking the remaining sockets when the error reporter throws", () => {
        const heartbeat = createHeartbeat({
            intervalMs: 1000,
            onError: () => {
                throw new Error("the caller's onError is broken");
            },
            timeoutMs: 3000,
        });
        const broken = createFakeSocket();
        const healthy = createFakeSocket();
        let beats = 0;
        heartbeat.track(broken, () => {
            throw new Error("the socket cannot be written to");
        });
        heartbeat.track(healthy, () => {
            beats += 1;
        });

        vi.advanceTimersByTime(1000);

        expect(broken.terminated).toBe(true);
        expect(healthy.terminated).toBe(false);
        expect(beats).toBe(1);
        heartbeat.dispose();
    });

    it("rejects an interval or a timeout that is not a non-negative number", () => {
        expect(() => createHeartbeat({ intervalMs: -1, timeoutMs: 1000 })).toThrow("non-negative");
        expect(() => createHeartbeat({ intervalMs: Number.NaN, timeoutMs: 1000 })).toThrow("non-negative");
        expect(() => createHeartbeat({ intervalMs: 1000, timeoutMs: -1 })).toThrow("non-negative");
        expect(() => createHeartbeat({ intervalMs: 1000, timeoutMs: Number.NaN })).toThrow("non-negative");
    });
});
