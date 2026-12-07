import type { SessionSnapshot, SessionState } from "@pivia/protocol";

import { describe, expect, it, vi } from "vitest";

import type { SessionClient } from "./types";

import { createSessionPool } from "./pool";

function createMockClient(): SessionClient {
    return {
        attachSession: vi.fn((sessionId: string) =>
            Promise.resolve({
                requestId: "r1",
                snapshot: makeSnapshot(sessionId, false),
                type: "session:attached" as const,
            }),
        ),
        detachSession: vi.fn().mockResolvedValue({ ok: true, requestId: "r2", type: "session:detach" }),
        getTranscript: vi.fn().mockResolvedValue({
            entries: { data: [], mode: "inline" },
            entriesVersion: "v1",
            leafId: null,
            mode: "full",
        }),
        sendSessionCommand: vi.fn().mockResolvedValue({ ok: true, requestId: "r3", type: "session:command" }),
        sendSessionUiResponse: vi.fn().mockResolvedValue({ ok: true, requestId: "r4", type: "session:ui-response" }),
    };
}

function makeRuntimeState(isStreaming: boolean): SessionState {
    return {
        autoCompactionEnabled: true,
        contextUsage: null,
        followUpMessages: [],
        followUpMode: "all",
        isCompacting: false,
        isStreaming,
        model: null,
        steeringMessages: [],
        steeringMode: "all",
        thinkingLevel: "off",
    };
}

function makeSnapshot(sessionId: string, isStreaming: boolean): SessionSnapshot {
    return {
        config: { models: [], skills: [], slashCommands: [] },
        liveMessage: null,
        pendingUiRequests: [],
        sessionId,
        state: makeRuntimeState(isStreaming),
        transcript: {
            entries: { data: [], mode: "inline" },
            entriesVersion: "v1",
            leafId: null,
            mode: "full",
        },
        ui: { statuses: [], title: null, widgets: [] },
    };
}

describe("createSessionPool", () => {
    it("keeps background sessions attached, tracks index state, and removes on explicit detach", () => {
        const pool = createSessionPool({ client: createMockClient() });
        pool.setActiveHost("host-1");

        pool.setVisibleSessions(new Set(["s1"]));
        pool.handleStreamMessage({
            sessionId: "s1",
            snapshot: makeSnapshot("s1", true),
            type: "session:snapshot",
        });

        // Switch visibility across multiple sessions -> previous sessions remain attached in background.
        pool.setVisibleSessions(new Set(["s2"]));
        pool.setVisibleSessions(new Set(["s3"]));

        expect(pool.getStore("s1")).not.toBeNull();
        expect(pool.getStore("s2")).not.toBeNull();
        expect(pool.getStore("s3")).not.toBeNull();
        expect(pool.index.getState()).toEqual({
            attachedIds: ["s1", "s2", "s3"],
            busyIds: ["s1"],
            pendingUiIds: [],
            visibleIds: ["s3"],
        });

        pool.handleStreamMessage({
            sessionId: "s1",
            state: makeRuntimeState(false),
            type: "session:state",
        });

        expect(pool.getStore("s1")).not.toBeNull();
        expect(pool.index.getState().busyIds).toEqual([]);

        pool.detach("s2");
        expect(pool.getStore("s2")).toBeNull();
        expect(pool.index.getState().attachedIds).toEqual(["s1", "s3"]);
        pool.dispose();
    });

    it("re-keys a pooled store on session:replaced and notifies callback", () => {
        const onSessionReplaced = vi.fn();
        const pool = createSessionPool({ client: createMockClient(), onSessionReplaced });
        pool.setActiveHost("host-1");

        const session = pool.attach("s-old");
        pool.handleStreamMessage({
            nextSessionId: "s-new",
            sessionId: "s-old",
            type: "session:replaced",
        });

        expect(pool.getStore("s-old")).toBeNull();
        expect(pool.getStore("s-new")).toBe(session);
        expect(session.store.getState().sessionId).toBe("s-new");
        expect(onSessionReplaced).toHaveBeenCalledWith("s-old", "s-new");
        pool.dispose();
    });

    it("ref-counts pane visibility via retainVisibility and keeps stores attached after release", () => {
        const pool = createSessionPool({ client: createMockClient() });
        pool.setActiveHost("host-1");

        const releasePane1 = pool.retainVisibility("s1");
        const releasePane2 = pool.retainVisibility("s1");

        expect(pool.getStore("s1")).not.toBeNull();
        expect(pool.index.getState().visibleIds).toEqual(["s1"]);
        expect(pool.index.getState().attachedIds).toEqual(["s1"]);

        // Releasing one of two visible panes keeps s1 visible and idempotently ignores repeats.
        releasePane1();
        releasePane1();
        expect(pool.index.getState().visibleIds).toEqual(["s1"]);

        // Releasing the last pane clears visibleIds while keeping s1 attached in the pool.
        releasePane2();
        expect(pool.index.getState().visibleIds).toEqual([]);
        expect(pool.index.getState().attachedIds).toEqual(["s1"]);
        expect(pool.getStore("s1")).not.toBeNull();

        pool.dispose();
    });

    it("registers a created snapshot via attachCreated without sending a duplicate attach RPC", () => {
        const client = createMockClient();
        const pool = createSessionPool({ client });
        pool.setActiveHost("host-1");

        const snapshot = makeSnapshot("s-created", false);
        const createdStore = pool.attachCreated(snapshot);

        // Selecting and retaining the newly created session reuses the hydrated slot cleanly.
        pool.setVisibleSessions(new Set(["s-created"]));
        const release = pool.retainVisibility("s-created");

        expect(pool.getStore("s-created")).toBe(createdStore);
        expect(createdStore.store.getState().attachment).toEqual({ kind: "attached" });
        expect(client.attachSession).not.toHaveBeenCalled();

        release();
        pool.dispose();
    });
});
