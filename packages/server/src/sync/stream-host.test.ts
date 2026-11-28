import {
    createSyncFrameParser,
    isRecord,
    parseSyncEpoch,
    parseSyncSeq,
    type SyncCursor,
    type SyncEpoch,
    type SyncFrame,
    type SyncSeq,
    WS_CLOSE_CODE,
} from "@pivia/protocol";
import { describe, expect, it } from "vitest";

import type { SyncTransportClient } from "./ws-guard.ts";

import { ReplayRingBuffer } from "./replay-buffer.ts";
import { SyncStreamHost } from "./stream-host.ts";

type TestDelta = { readonly value: string };

type TestFrame = SyncFrame<"test", TestSnapshot, TestDelta>;

type TestSnapshot = { readonly items: readonly string[] };
function epoch<D extends string>(raw: string): SyncEpoch<D> {
    const parsed = parseSyncEpoch<D>(raw);
    if (parsed === null) {
        throw new Error(`Invalid epoch: ${raw}`);
    }
    return parsed;
}
function seq<D extends string>(raw: number): SyncSeq<D> {
    const parsed = parseSyncSeq<D>(raw);
    if (parsed === null) {
        throw new Error(`Invalid seq: ${raw}`);
    }
    return parsed;
}

const parseTestFrame = createSyncFrameParser<"test", TestSnapshot, TestDelta>({
    parseDelta: (raw) => (isRecord(raw) && typeof raw["value"] === "string" ? { value: raw["value"] } : null),
    parseSnapshot: (raw) =>
        isRecord(raw) && Array.isArray(raw["items"]) && raw["items"].every((v) => typeof v === "string")
            ? { items: raw["items"] }
            : null,
});

function createMockTransport() {
    const frames: TestFrame[] = [];
    const closed: Array<{ readonly code: number; readonly reason: string }> = [];
    const client: SyncTransportClient = {
        close(code, reason) {
            closed.push({ code, reason });
        },
        sendRaw(raw) {
            const parsed = parseTestFrame(JSON.parse(raw) as unknown);
            if (parsed === null) {
                throw new Error(`Unexpected invalid frame: ${raw}`);
            }
            frames.push(parsed);
        },
    };
    return { client, closed, frames };
}

describe("SyncStreamHost", () => {
    it("advances monotonic seq even with zero subscribers and serves Tier 1 replay", () => {
        const e1 = epoch<"test">("e1");
        const buffer = new ReplayRingBuffer<"test", TestDelta>({ epoch: e1 });
        const host = new SyncStreamHost<"test", TestSnapshot, TestDelta>({
            buffer,
            getSnapshot: () => ({ cursor: buffer.currentCursor, snapshot: { items: ["a", "b"] } }),
        });

        host.publish({ value: "a" });
        host.publish({ value: "b" });
        expect(host.subscriberCount).toBe(0);
        expect(buffer.currentSeq).toBe(2);

        const c1 = createMockTransport();
        const detach = host.attach(c1.client, { cursor: { epoch: e1, seq: seq<"test">(1) } });
        expect(c1.frames).toEqual([
            {
                cursor: { epoch: e1, seq: 2 },
                deltas: [{ payload: { value: "b" }, seq: 2 }],
                fromSeq: 1,
                type: "sync:replay",
            },
        ]);

        host.publish({ value: "c" });
        expect(c1.frames[1]).toEqual({
            cursor: { epoch: e1, seq: 3 },
            delta: { value: "c" },
            type: "sync:delta",
        });
        detach();
        expect(host.subscriberCount).toBe(0);
    });

    it("drains handshaking pending frames strictly above snapshot watermark without duplicates", async () => {
        const e1 = epoch<"test">("e1");
        const buffer = new ReplayRingBuffer<"test", TestDelta>({ epoch: e1 });
        const items: string[] = [];

        const snapshotGate = Promise.withResolvers<{ cursor: SyncCursor<"test">; items: readonly string[] }>();
        const host = new SyncStreamHost<"test", TestSnapshot, TestDelta>({
            buffer,
            getSnapshot: async () => {
                const settled = await snapshotGate.promise;
                return { cursor: settled.cursor, snapshot: { items: settled.items } };
            },
        });

        const mutate = (value: string) => {
            items.push(value);
            host.publish({ value });
        };

        mutate("first");
        const c1 = createMockTransport();
        host.attach(c1.client);

        // Mutation 2 is already reflected in the async snapshot at seq 2; mutation 3 arrives after.
        mutate("second");
        const cursorAtSnapshot = buffer.currentCursor;
        const snapshotItems = [...items];
        mutate("third");

        snapshotGate.resolve({ cursor: cursorAtSnapshot, items: snapshotItems });
        await Promise.resolve();
        await Promise.resolve();

        expect(c1.frames).toEqual([
            { cursor: { epoch: e1, seq: 2 }, snapshot: { items: ["first", "second"] }, type: "sync:snapshot" },
            { cursor: { epoch: e1, seq: 3 }, delta: { value: "third" }, type: "sync:delta" },
        ]);
    });

    it("emits sync:resync when handshaking pending buffer overflows and closes on snapshot error", async () => {
        const e1 = epoch<"test">("e1");
        const buffer = new ReplayRingBuffer<"test", TestDelta>({ epoch: e1 });
        const gate = Promise.withResolvers<void>();
        const host = new SyncStreamHost<"test", TestSnapshot, TestDelta>({
            buffer,
            getSnapshot: async () => {
                await gate.promise;
                return { cursor: buffer.currentCursor, snapshot: { items: [] } };
            },
            maxPendingPerClient: 2,
        });

        const c1 = createMockTransport();
        host.attach(c1.client);
        host.publish({ value: "1" });
        host.publish({ value: "2" });
        host.publish({ value: "3" }); // overflows cap of 2

        gate.resolve();
        await Promise.resolve();
        await Promise.resolve();

        expect(c1.frames).toEqual([{ reason: "buffer_evicted", type: "sync:resync" }]);
        expect(c1.closed).toEqual([{ code: WS_CLOSE_CODE.normal, reason: "Handshake resync required" }]);
        expect(host.subscriberCount).toBe(0);

        const failingHost = new SyncStreamHost<"test", TestSnapshot, TestDelta>({
            buffer,
            getSnapshot: () => Promise.reject(new Error("disk error")),
        });
        const c2 = createMockTransport();
        failingHost.attach(c2.client);
        await Promise.resolve();
        await Promise.resolve();
        expect(c2.closed).toEqual([{ code: WS_CLOSE_CODE.internalError, reason: "Snapshot unavailable" }]);
        expect(failingHost.subscriberCount).toBe(0);
    });

    it("aborts cleanly when client detaches during async snapshot and closes on dispose", async () => {
        const e1 = epoch<"test">("e1");
        const buffer = new ReplayRingBuffer<"test", TestDelta>({ epoch: e1 });
        const gate = Promise.withResolvers<void>();
        const host = new SyncStreamHost<"test", TestSnapshot, TestDelta>({
            buffer,
            getSnapshot: async () => {
                await gate.promise;
                return { cursor: buffer.currentCursor, snapshot: { items: ["x"] } };
            },
        });

        const c1 = createMockTransport();
        const detach = host.attach(c1.client);
        detach();
        gate.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(c1.frames).toEqual([]);

        const c2 = createMockTransport();
        host.attach(c2.client);
        host.dispose();
        expect(c2.closed).toEqual([{ code: WS_CLOSE_CODE.goingAway, reason: "Stream disposed" }]);

        const c3 = createMockTransport();
        host.attach(c3.client);
        expect(c3.closed).toEqual([{ code: WS_CLOSE_CODE.goingAway, reason: "Stream disposed" }]);
    });
});
