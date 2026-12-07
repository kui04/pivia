import { describe, expect, it } from "vitest";

import type { CachedSessionEntry } from "@/core/cache";

import { selectSessionPanelStageView } from "./stage";

const SAMPLE_ENTRY: CachedSessionEntry = {
    id: "u-1",
    message: { content: "hi", role: "user", timestamp: 1 },
    parentId: null,
    timestamp: "2026-01-01T00:00:01.000Z",
    type: "message",
};

describe("selectSessionPanelStageView", () => {
    it("shows loading before the initial snapshot or cache arrives", () => {
        expect(
            selectSessionPanelStageView({
                attachment: { kind: "hydrating" },
                hasLiveStream: false,
                transcript: { kind: "empty" },
            }),
        ).toEqual({ kind: "loading" });

        expect(
            selectSessionPanelStageView({
                attachment: { kind: "attaching" },
                hasLiveStream: false,
                transcript: { kind: "empty" },
            }),
        ).toEqual({ kind: "loading" });
    });

    it("surfaces terminal attach errors or closures when no cached entries exist", () => {
        expect(
            selectSessionPanelStageView({
                attachment: { kind: "error", message: "Socket offline" },
                hasLiveStream: false,
                transcript: { kind: "empty" },
            }),
        ).toEqual({ closed: false, kind: "terminalError", message: "Socket offline" });

        expect(
            selectSessionPanelStageView({
                attachment: { kind: "closed", message: "Session removed" },
                hasLiveStream: false,
                transcript: { kind: "empty" },
            }),
        ).toEqual({ closed: true, kind: "terminalError", message: "Session removed" });
    });

    it("shows empty once attached with zero persisted entries and no active stream", () => {
        expect(
            selectSessionPanelStageView({
                attachment: { kind: "attached" },
                hasLiveStream: false,
                transcript: {
                    entries: [],
                    entriesVersion: "v0",
                    kind: "loaded",
                    leafId: null,
                    sync: { kind: "synced" },
                },
            }),
        ).toEqual({ kind: "empty" });
    });

    it("keeps cached transcript visible with a non-blocking banner on sync error", () => {
        expect(
            selectSessionPanelStageView({
                attachment: { kind: "attached" },
                hasLiveStream: false,
                transcript: {
                    entries: [SAMPLE_ENTRY],
                    entriesVersion: "v1",
                    kind: "loaded",
                    leafId: "u-1",
                    sync: { kind: "error", message: "Network timeout" },
                },
            }),
        ).toEqual({ kind: "transcript", syncError: "Network timeout" });
    });

    it("surfaces syncError over an empty loaded transcript", () => {
        expect(
            selectSessionPanelStageView({
                attachment: { kind: "attached" },
                hasLiveStream: false,
                transcript: {
                    entries: [],
                    entriesVersion: "v0",
                    kind: "loaded",
                    leafId: null,
                    sync: { kind: "error", message: "503" },
                },
            }),
        ).toEqual({ kind: "syncError", message: "503" });
    });

    it("shows transcript as soon as a live stream starts on an empty session", () => {
        expect(
            selectSessionPanelStageView({
                attachment: { kind: "attached" },
                hasLiveStream: true,
                transcript: {
                    entries: [],
                    entriesVersion: "v0",
                    kind: "loaded",
                    leafId: null,
                    sync: { kind: "synced" },
                },
            }),
        ).toEqual({ kind: "transcript", syncError: null });
    });
});
