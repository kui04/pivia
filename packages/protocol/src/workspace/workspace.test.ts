import { describe, expect, it } from "vitest";

import { parseWorkspaceWsServerMessage } from "./index.ts";

describe("workspace codecs", () => {
    it("parses workspace SyncFrame messages and rejects malformed payloads", () => {
        const sessionSummary = {
            attachedClients: 1,
            createdAtMs: 1000,
            cwd: "/workspace/repo",
            firstMessage: "hi",
            hasParent: false,
            id: "session-1",
            messageCount: 2,
            modifiedAtMs: 2000,
            name: "First session",
            runtimeState: "idle",
        };

        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 0 },
                snapshot: { sessions: [sessionSummary], updatedAtMs: 3000 },
                type: "sync:snapshot",
            }),
        ).toEqual({
            cursor: { epoch: "epoch-1", seq: 0 },
            snapshot: { sessions: [sessionSummary], updatedAtMs: 3000 },
            type: "sync:snapshot",
        });

        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 1 },
                delta: { item: sessionSummary, op: "upsert" },
                type: "sync:delta",
            }),
        ).toEqual({
            cursor: { epoch: "epoch-1", seq: 1 },
            delta: { item: sessionSummary, op: "upsert" },
            type: "sync:delta",
        });

        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 2 },
                delta: {
                    id: "session-1",
                    op: "patch",
                    patch: {
                        attachedClients: 2,
                        firstMessage: "full message",
                        messageCount: 3,
                        modifiedAtMs: 2500,
                        name: null,
                        runtimeState: "streaming",
                    },
                },
                type: "sync:delta",
            }),
        ).toEqual({
            cursor: { epoch: "epoch-1", seq: 2 },
            delta: {
                id: "session-1",
                op: "patch",
                patch: {
                    attachedClients: 2,
                    firstMessage: "full message",
                    messageCount: 3,
                    modifiedAtMs: 2500,
                    name: null,
                    runtimeState: "streaming",
                },
            },
            type: "sync:delta",
        });

        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 3 },
                delta: { id: "session-1", op: "remove" },
                type: "sync:delta",
            }),
        ).toEqual({
            cursor: { epoch: "epoch-1", seq: 3 },
            delta: { id: "session-1", op: "remove" },
            type: "sync:delta",
        });

        expect(parseWorkspaceWsServerMessage(null)).toBeNull();
        expect(parseWorkspaceWsServerMessage({ type: "unknown_type" })).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                snapshot: { sessions: [sessionSummary], updatedAtMs: 3000 },
                type: "sync:snapshot",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 0 },
                snapshot: { sessions: [{ ...sessionSummary, id: "../bad" }], updatedAtMs: 3000 },
                type: "sync:snapshot",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 0 },
                snapshot: { sessions: [sessionSummary], updatedAtMs: Number.NaN },
                type: "sync:snapshot",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 1 },
                delta: { item: { ...sessionSummary, runtimeState: "bogus" }, op: "upsert" },
                type: "sync:delta",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "", seq: 1 },
                delta: { item: sessionSummary, op: "upsert" },
                type: "sync:delta",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 2 },
                delta: { id: "../bad", op: "patch", patch: { runtimeState: "idle" } },
                type: "sync:delta",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 2 },
                delta: { id: "session-1", op: "patch", patch: {} },
                type: "sync:delta",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 2 },
                delta: { id: "session-1", op: "patch", patch: { runtimeState: "bogus" } },
                type: "sync:delta",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: -1 },
                delta: { id: "session-1", op: "remove" },
                type: "sync:delta",
            }),
        ).toBeNull();
        expect(
            parseWorkspaceWsServerMessage({
                cursor: { epoch: "epoch-1", seq: 3 },
                delta: { id: "../bad", op: "remove" },
                type: "sync:delta",
            }),
        ).toBeNull();
    });
});
