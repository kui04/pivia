import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingMessages } from "./queue.ts";

import { DEFAULT_QUEUE_FRAME_MS, OutboundQueue } from "./queue.ts";

interface Harness {
    readonly channel: { messages: string[]; send(message: string): void; writable: boolean };
    readonly pending: PendingMessages<string>;
    readonly queue: OutboundQueue<string>;
    readonly reported: unknown[];
}

/** A queue over a plain list, with an optional replacement snapshot. */
function createQueue(options: { maxQueuedMessages?: number; resync?: () => string } = {}): Harness {
    const channel = {
        messages: [] as string[],
        send(message: string): void {
            channel.messages.push(message);
        },
        writable: true,
    };
    const queued: string[] = [];
    const reported: unknown[] = [];
    const pending: PendingMessages<string> = {
        add(message) {
            queued.push(message);
        },
        clear() {
            queued.length = 0;
        },
        get size() {
            return queued.length;
        },
        take() {
            return queued.shift();
        },
    };
    const queue = new OutboundQueue<string>({
        channel,
        onError: (error) => {
            reported.push(error);
        },
        pending,
        ...(options.maxQueuedMessages === undefined
            ? {}
            : {
                  recovery: {
                      maxQueuedMessages: options.maxQueuedMessages,
                      resync: options.resync ?? (() => "snapshot"),
                      written: () => {},
                  },
              }),
    });
    return { channel, pending, queue, reported };
}

describe("OutboundQueue", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("writes one frame after the frame ends", () => {
        const { channel, queue } = createQueue();

        queue.push("a");
        expect(channel.messages).toHaveLength(0);

        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toEqual(["a"]);
        queue.dispose();
    });

    it("holds the queue while the client is behind and resumes when it catches up", () => {
        const { channel, queue } = createQueue();
        channel.writable = false;

        queue.push("a");
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        expect(channel.messages).toHaveLength(0);

        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toEqual(["a"]);
        queue.dispose();
    });

    it("stops a pass as soon as the socket refuses more", () => {
        const { channel, queue } = createQueue();
        let accepted = 1;
        channel.send = (message: string) => {
            channel.messages.push(message);
            if (channel.messages.length >= accepted) {
                channel.writable = false;
            }
        };

        queue.push("a");
        queue.push("b");
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        expect(channel.messages).toEqual(["a"]);

        accepted = 2;
        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        expect(channel.messages).toEqual(["a", "b"]);
        queue.dispose();
    });

    it("replaces a backlog past the limit with one replacement message", () => {
        const { channel, queue } = createQueue({ maxQueuedMessages: 2 });
        channel.writable = false;

        queue.push("a");
        queue.push("b");
        queue.push("c");
        // Everything queued after the drop is stale: the replacement already carries its effect.
        queue.push("d");

        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toEqual(["snapshot"]);

        // The queue is live again after the replacement.
        queue.push("e");
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        expect(channel.messages).toEqual(["snapshot", "e"]);
        queue.dispose();
    });

    it("writes one message at once without waiting for a frame", () => {
        const { channel, queue } = createQueue();

        queue.write("snapshot");

        expect(channel.messages).toEqual(["snapshot"]);
        queue.dispose();
    });

    it("delivers what waits before it stops", () => {
        const { channel, queue } = createQueue();

        queue.push("a");
        queue.close();
        queue.push("b");
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toEqual(["a"]);
    });

    it("drops what waits when the client is gone", () => {
        const { channel, queue } = createQueue();

        queue.push("a");
        queue.dispose();
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toEqual([]);
    });

    it("reports a throwing replacement instead of letting it escape the frame", () => {
        const { channel, queue, reported } = createQueue({
            maxQueuedMessages: 1,
            resync: () => {
                throw new Error("broken snapshot");
            },
        });
        channel.writable = false;
        queue.push("a");
        queue.push("b");
        channel.writable = true;

        expect(() => {
            vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        }).not.toThrow();

        expect(channel.messages).toEqual([]);
        expect(reported).toHaveLength(1);
        queue.dispose();
    });

    it("rejects a frame length that cannot time a frame", () => {
        expect(() => createQueueWith({ frameMs: -1 })).toThrow(RangeError);
        expect(() => createQueueWith({ frameMs: Number.NaN })).toThrow(RangeError);
    });

    it("rejects a limit that cannot hold one message", () => {
        expect(() =>
            createQueueWith({ recovery: { maxQueuedMessages: 0, resync: () => "", written: () => {} } }),
        ).toThrow(RangeError);
    });
});

/** Build a queue with raw options, for the constructor checks. */
function createQueueWith(
    options: Partial<{
        frameMs: number;
        recovery: { maxQueuedMessages: number; resync: () => string; written: (message: string) => void };
    }>,
): OutboundQueue<string> {
    return new OutboundQueue<string>({
        channel: { send: () => {}, writable: true },
        pending: { add: () => {}, clear: () => {}, size: 0, take: () => undefined },
        ...options,
    });
}
