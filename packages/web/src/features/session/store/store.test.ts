import type { SessionSnapshot } from "@pivia/protocol";

import { describe, expect, it, vi } from "vitest";

import type { CachedSessionEntry, SessionCache } from "@/core/cache";

import type { SessionClient } from "./types";

import { createSessionStore } from "./store";

function createMockCache(overrides: Partial<SessionCache> = {}): SessionCache {
    return {
        applyTranscript: vi.fn().mockResolvedValue({
            kind: "applied",
            snapshot: {
                cursor: { entriesVersion: "v1", since: "e1" },
                entries: [makeEntry("e1")],
                entriesVersion: "v1",
                leafId: "e1",
                updatedAtMs: 1000,
            },
        }),
        deleteSession: vi.fn().mockResolvedValue(undefined),
        readCursor: vi.fn().mockResolvedValue(null),
        readSession: vi.fn().mockResolvedValue({ kind: "miss" }),
        ...overrides,
    };
}

function createMockClient(overrides: Partial<SessionClient> = {}): SessionClient {
    return {
        attachSession: vi.fn((sessionId: string) =>
            Promise.resolve({
                requestId: "r1",
                snapshot: {
                    ...makeSnapshot({
                        entries: { data: [], mode: "inline" },
                        entriesVersion: "v1",
                        leafId: null,
                        mode: "full",
                    }),
                    sessionId,
                },
                type: "session:attached" as const,
            }),
        ),
        detachSession: vi.fn().mockResolvedValue({ ok: true, requestId: "r2", type: "session:detach" }),
        getTranscript: vi.fn().mockResolvedValue({
            entries: { data: [makeEntry("e1"), makeEntry("e2")], mode: "inline" },
            entriesVersion: "v1",
            leafId: "e2",
            mode: "full",
        }),
        sendSessionCommand: vi.fn().mockResolvedValue({ ok: true, requestId: "r3", type: "session:command" }),
        sendSessionUiResponse: vi.fn().mockResolvedValue({ ok: true, requestId: "r4", type: "session:ui-response" }),
        ...overrides,
    };
}

function makeEntry(id: string): CachedSessionEntry {
    return {
        id,
        message: { content: `text-${id}`, role: "user", timestamp: 1000 },
        parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message",
    };
}

function makeSnapshot(transcript: SessionSnapshot["transcript"]): SessionSnapshot {
    return {
        config: { models: [], skills: [], slashCommands: [] },
        liveMessage: null,
        pendingUiRequests: [],
        sessionId: "sess-1",
        state: {
            autoCompactionEnabled: true,
            contextUsage: null,
            followUpMessages: [],
            followUpMode: "all",
            isCompacting: false,
            isStreaming: false,
            model: null,
            steeringMessages: [],
            steeringMode: "all",
            thinkingLevel: "off",
        },
        transcript,
        ui: { statuses: [], title: null, widgets: [] },
    };
}

describe("createSessionStore", () => {
    it("hydrates from cache before attaching with resume cursor", async () => {
        const attachSession = vi.fn().mockResolvedValue({
            requestId: "r1",
            snapshot: makeSnapshot({
                entries: { data: [makeEntry("e1")], mode: "inline" },
                entriesVersion: "v1",
                leafId: "e1",
                mode: "full",
            }),
            type: "session:attached",
        });
        const client = createMockClient({ attachSession });
        const cache = createMockCache({
            readSession: vi.fn().mockResolvedValue({
                kind: "hit",
                value: {
                    cursor: { entriesVersion: "v1", since: "e1" },
                    entries: [makeEntry("e1")],
                    entriesVersion: "v1",
                    leafId: "e1",
                    updatedAtMs: 500,
                },
            }),
        });
        const session = createSessionStore({ cache, client, sessionId: "sess-1" });

        await session.actions.attach("host-1");

        expect(attachSession).toHaveBeenCalledWith("sess-1", {
            entriesVersion: "v1",
            since: "e1",
        });
        expect(session.store.getState().transcript).toMatchObject({
            entries: [makeEntry("e1")],
            kind: "loaded",
        });
    });

    it("fetches full transcript over HTTP when snapshot delivers entries.mode === 'fetch'", async () => {
        const getTranscript = vi.fn().mockResolvedValue({
            entries: { data: [makeEntry("e1"), makeEntry("e2")], mode: "inline" },
            entriesVersion: "v1",
            leafId: "e2",
            mode: "full",
        });
        const client = createMockClient({ getTranscript });
        const cache = createMockCache();
        const session = createSessionStore({ cache, client, sessionId: "sess-1" });

        await session.actions.attach("host-1");
        session.actions.handleStreamMessage({
            sessionId: "sess-1",
            snapshot: makeSnapshot({
                entries: { mode: "fetch" },
                entriesVersion: "v1",
                leafId: "e2",
                mode: "full",
            }),
            type: "session:snapshot",
        });

        await vi.waitFor(() => {
            expect(session.store.getState().transcript).toEqual({
                entries: [makeEntry("e1"), makeEntry("e2")],
                entriesVersion: "v1",
                kind: "loaded",
                leafId: "e2",
                sync: { kind: "synced" },
            });
        });
        expect(getTranscript).toHaveBeenCalledTimes(1);
    });

    it("hydrates attachment and runtime directly from attachSession response snapshot", async () => {
        const getTranscript = vi.fn().mockResolvedValue({
            entries: { data: [makeEntry("e1")], mode: "inline" },
            entriesVersion: "v2",
            leafId: "e1",
            mode: "full",
        });
        const attachSession = vi.fn().mockResolvedValue({
            requestId: "r1",
            snapshot: makeSnapshot({
                entries: { mode: "fetch" },
                entriesVersion: "v2",
                leafId: "e1",
                mode: "full",
            }),
            type: "session:attached",
        });
        const client = createMockClient({ attachSession, getTranscript });
        const session = createSessionStore({ client, sessionId: "sess-1" });

        await session.actions.attach("host-1");

        expect(session.store.getState().attachment).toEqual({ kind: "attached" });
        expect(session.store.getState().runtime).not.toBeNull();
        await vi.waitFor(() => {
            expect(session.store.getState().transcript).toMatchObject({
                entries: [makeEntry("e1")],
                entriesVersion: "v2",
                kind: "loaded",
            });
        });
    });

    it("hydrates a created snapshot via attachSnapshot without calling client.attachSession", () => {
        const attachSession = vi.fn();
        const client = createMockClient({ attachSession });
        const session = createSessionStore({ client, sessionId: "sess-created" });

        session.actions.attachSnapshot("host-1", {
            ...makeSnapshot({
                entries: { data: [], mode: "inline" },
                entriesVersion: "v0",
                leafId: null,
                mode: "full",
            }),
            sessionId: "sess-created",
        });

        expect(attachSession).not.toHaveBeenCalled();
        expect(session.store.getState().attachment).toEqual({ kind: "attached" });
        expect(session.store.getState().runtime).not.toBeNull();
    });
});
