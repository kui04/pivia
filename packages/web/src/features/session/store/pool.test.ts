import type { SessionSnapshot, SessionState } from "@pivia/protocol";

import { describe, expect, it, vi } from "vitest";

import type { SessionPoolClient } from "./types";

import { createSessionPool } from "./pool";

function createMockClient(): SessionPoolClient {
    return {
        attachSession: vi.fn((sessionId: string) =>
            Promise.resolve({
                requestId: "r1",
                snapshot: makeSnapshot(sessionId, false),
                type: "session:attached" as const,
            }),
        ),
        branchSession: vi.fn(() =>
            Promise.resolve({
                selectedText: null,
                sessionId: "s-branched",
            }),
        ),
        createSession: vi.fn(() =>
            Promise.resolve({
                requestId: "r-create",
                snapshot: makeSnapshot("s-new-created", false),
                type: "session:created" as const,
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

        const release1 = pool.retainVisibility("s1");
        pool.handleStreamMessage({
            sessionId: "s1",
            snapshot: {
                ...makeSnapshot("s1", true),
                pendingUiRequests: [
                    {
                        id: "req-1",
                        message: "Approve?",
                        method: "confirm",
                        title: "Confirm",
                        type: "extension_ui_request",
                    },
                ],
            },
            type: "session:snapshot",
        });

        // Switch visibility across multiple sessions -> previous sessions remain attached in background.
        release1();
        const release2 = pool.retainVisibility("s2");
        release2();
        const release3 = pool.retainVisibility("s3");

        expect(pool.getStore("s1")).not.toBeNull();
        expect(pool.getStore("s2")).not.toBeNull();
        expect(pool.getStore("s3")).not.toBeNull();
        expect(pool.index.getState()).toEqual({
            attachedIds: ["s1", "s2", "s3"],
            pendingUiIds: ["s1"],
        });

        pool.handleStreamMessage({
            id: "req-1",
            sessionId: "s1",
            type: "session:ui-resolved",
        });

        expect(pool.getStore("s1")).not.toBeNull();
        expect(pool.index.getState().pendingUiIds).toEqual([]);

        pool.detach("s2");
        expect(pool.getStore("s2")).toBeNull();
        expect(pool.index.getState().attachedIds).toEqual(["s1", "s3"]);
        release3();
        pool.dispose();
    });

    it("re-keys a pooled store on session:replaced and notifies subscribers", () => {
        const onSessionReplaced = vi.fn();
        const pool = createSessionPool({ client: createMockClient() });
        const unsubscribe = pool.subscribeReplaced(onSessionReplaced);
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
        unsubscribe();
        pool.dispose();
    });

    it("ref-counts panel visibility via retainVisibility and re-attaches visible panels on host change", () => {
        const client = createMockClient();
        const pool = createSessionPool({ client });
        pool.setActiveHost("host-1");

        const releasePanel1 = pool.retainVisibility("s1");
        const releasePanel2 = pool.retainVisibility("s1");

        expect(pool.getStore("s1")).not.toBeNull();
        expect(pool.index.getState().attachedIds).toEqual(["s1"]);
        expect(client.attachSession).toHaveBeenCalledTimes(1);

        // Releasing one of two visible panels keeps s1 retained and idempotently ignores repeats.
        releasePanel1();
        releasePanel1();

        // Switching hosts re-attaches still-visible panels on the new host.
        pool.setActiveHost("host-2");
        expect(client.attachSession).toHaveBeenCalledTimes(2);
        expect(client.attachSession).toHaveBeenLastCalledWith("s1", undefined);

        // Releasing the last panel keeps s1 attached in the pool until explicitly detached.
        releasePanel2();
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

        // Retaining the newly created session reuses the hydrated slot cleanly.
        const release = pool.retainVisibility("s-created");

        expect(pool.getStore("s-created")).toBe(createdStore);
        expect(createdStore.store.getState().attachment).toEqual({ kind: "attached" });
        expect(client.attachSession).not.toHaveBeenCalled();

        release();
        pool.dispose();
    });

    it("creates, branches, reattaches, and renames sessions via SessionPool commands", async () => {
        const client = createMockClient();
        vi.mocked(client.branchSession).mockResolvedValueOnce({
            selectedText: "seeded prompt",
            sessionId: "s-branched",
        });
        const pool = createSessionPool({ client });
        pool.setActiveHost("host-1");

        const createdId = await pool.createSession("/tmp/proj");
        expect(createdId).toBe("s-new-created");
        expect(pool.getStore("s-new-created")?.store.getState().attachment).toEqual({ kind: "attached" });

        const branchedId = await pool.branchSession("s-new-created", { entryId: "e-1", position: "at" });
        expect(branchedId).toBe("s-branched");
        expect(pool.getStore("s-branched")?.store.getState().editorText?.text).toBe("seeded prompt");

        await pool.renameSession("s-new-created", "Renamed");
        expect(client.sendSessionCommand).toHaveBeenCalledWith("s-new-created", {
            name: "Renamed",
            type: "set_session_name",
        });

        await pool.renameSession("s-unpooled", "Transient");
        expect(client.attachSession).toHaveBeenCalledWith("s-unpooled");
        expect(client.sendSessionCommand).toHaveBeenCalledWith("s-unpooled", {
            name: "Transient",
            type: "set_session_name",
        });
        expect(client.detachSession).toHaveBeenCalledWith("s-unpooled");

        await pool.reattachSession("s-new-created");
        expect(pool.getStore("s-new-created")?.store.getState().attachment).toEqual({ kind: "attached" });

        pool.dispose();
    });

    it("rejects pending reattachSession waiters if the session is detached mid-flight", async () => {
        const client = createMockClient();
        vi.mocked(client.attachSession).mockImplementationOnce(() => new Promise(() => {}));
        const pool = createSessionPool({ client });
        pool.setActiveHost("host-1");

        const reattachPromise = pool.reattachSession("s-pending");
        pool.detach("s-pending");

        await expect(reattachPromise).rejects.toThrow("Session detached before attachment completed.");
        pool.dispose();
    });
});
