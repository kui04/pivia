import type { SessionSnapshot, SessionStreamMessage, SessionTranscriptQuery } from "@pivia/protocol";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_QUEUE_FRAME_MS } from "../../ws/queue.ts";
import { MAX_OUTBOX_QUEUED_MESSAGES, SessionOutbox } from "./outbox.ts";

const SESSION_ID = "session";
const VERSION = "3:1.7.0";

interface Harness {
    readonly channel: { messages: SessionStreamMessage[]; writable: boolean };
    readonly outbox: SessionOutbox;
    readonly queries: SessionTranscriptQuery[];
}

/** One outbox whose replacement snapshots are recorded instead of built. */
function createOutbox(query: SessionTranscriptQuery = {}): Harness {
    const channel = {
        messages: [] as SessionStreamMessage[],
        send(message: SessionStreamMessage): void {
            channel.messages.push(message);
        },
        writable: true,
    };
    const queries: SessionTranscriptQuery[] = [];
    const outbox = new SessionOutbox({
        channel,
        query,
        snapshot: (position) => {
            queries.push(position);
            return { sessionId: SESSION_ID, snapshot: snapshotBody(), type: "session:snapshot" };
        },
    });
    return { channel, outbox, queries };
}

function entry(id: string) {
    return {
        id,
        parentId: null,
        thinkingLevel: "off",
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "thinking_level_change" as const,
    };
}

/** One message the queue never merges away, so the pending list grows one per push. */
function filler(index: number): SessionStreamMessage {
    return { id: `ui-${String(index)}`, sessionId: SESSION_ID, type: "session:ui-resolved" };
}

/** The smallest snapshot a replacement message can carry. */
function snapshotBody(entryIds: readonly string[] = []): SessionSnapshot {
    return {
        config: { models: [], skills: [], slashCommands: [] },
        liveMessage: null,
        pendingUiRequests: [],
        sessionId: SESSION_ID,
        state: {
            autoCompactionEnabled: true,
            contextUsage: null,
            followUpMessages: [],
            followUpMode: "one-at-a-time",
            isCompacting: false,
            isStreaming: false,
            model: null,
            steeringMessages: [],
            steeringMode: "one-at-a-time",
            thinkingLevel: "off",
        },
        transcript: {
            entries: { data: entryIds.map(entry), mode: "inline" as const },
            entriesVersion: VERSION,
            leafId: entryIds.at(-1) ?? null,
            mode: "full" as const,
        },
        ui: { statuses: [], title: null, widgets: [] },
    };
}

function transcriptMessage(ids: readonly string[]): SessionStreamMessage {
    return {
        sessionId: SESSION_ID,
        transcript: {
            entries: { data: ids.map(entry), mode: "inline" },
            entriesVersion: VERSION,
            leafId: ids.at(-1) ?? null,
            mode: "appended",
        },
        type: "session:transcript",
    };
}

describe("SessionOutbox", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("writes the first snapshot at once and resumes from its position", () => {
        const { channel, outbox, queries } = createOutbox();

        outbox.write({ sessionId: SESSION_ID, snapshot: snapshotBody(), type: "session:snapshot" });
        // A client that falls behind must not be sent the entries it already has.
        outbox.push(transcriptMessage(["e1", "e2"]));
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        channel.writable = false;
        for (let index = 0; index <= MAX_OUTBOX_QUEUED_MESSAGES; index += 1) {
            outbox.push(filler(index));
        }
        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages.at(-1)?.type).toBe("session:snapshot");
        expect(queries).toEqual([{ entriesVersion: VERSION, since: "e2" }]);
        outbox.dispose();
    });

    it("tracks the position of a snapshot sent via an RPC reply", () => {
        const { channel, outbox, queries } = createOutbox();

        outbox.recordSnapshot(snapshotBody(["e1", "e2"]));
        channel.writable = false;
        for (let index = 0; index <= MAX_OUTBOX_QUEUED_MESSAGES; index += 1) {
            outbox.push(filler(index));
        }
        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(queries).toEqual([{ entriesVersion: VERSION, since: "e2" }]);
        outbox.dispose();
    });

    it("starts from the cursor the client sent, so a reconnect is not sent the whole log", () => {
        const { channel, outbox, queries } = createOutbox({ entriesVersion: VERSION, since: "e5" });
        channel.writable = false;
        for (let index = 0; index <= MAX_OUTBOX_QUEUED_MESSAGES; index += 1) {
            outbox.push(filler(index));
        }
        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(queries).toEqual([{ entriesVersion: VERSION, since: "e5" }]);
        outbox.dispose();
    });

    it("asks for the whole log when the client cursor was a half pair", () => {
        const { channel, outbox, queries } = createOutbox({ since: "e5" });
        channel.writable = false;
        for (let index = 0; index <= MAX_OUTBOX_QUEUED_MESSAGES; index += 1) {
            outbox.push(filler(index));
        }
        channel.writable = true;
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(queries).toEqual([{}]);
        outbox.dispose();
    });

    it("delivers what waits before it stops", () => {
        const { channel, outbox } = createOutbox();

        outbox.push(transcriptMessage(["e1"]));
        outbox.close();
        outbox.push(transcriptMessage(["e2"]));
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toHaveLength(1);
    });

    it("drops what waits when the client is gone", () => {
        const { channel, outbox } = createOutbox();

        outbox.push(transcriptMessage(["e1"]));
        outbox.dispose();
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(channel.messages).toEqual([]);
    });
});
