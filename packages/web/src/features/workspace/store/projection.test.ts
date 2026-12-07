import type { SessionSummary } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import { buildSidebarModel, collectKnownCwds, folderLabel, sessionRowStatus, sessionTitle } from "./projection";

function makeSummary(overrides: Partial<SessionSummary> & Pick<SessionSummary, "id">): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 1_000,
        cwd: "/repo/alpha",
        firstMessage: `Message for ${overrides.id}`,
        name: null,
        runtimeState: "idle",
        ...overrides,
    };
}

describe("workspace sidebar projection", () => {
    it("resolves session title fallback order and folder labels", () => {
        expect(sessionTitle(makeSummary({ firstMessage: "First prompt", id: "s1", name: "  Auth refactor " }))).toEqual(
            {
                named: true,
                title: "Auth refactor",
            },
        );
        expect(sessionTitle(makeSummary({ firstMessage: "  First prompt  ", id: "s2", name: "   " }))).toEqual({
            named: false,
            title: "First prompt",
        });
        expect(sessionTitle(makeSummary({ firstMessage: "   ", id: "s3", name: null }))).toEqual({
            named: false,
            title: "Untitled session",
        });

        expect(folderLabel("/home/dev/pivia-rewrite/")).toBe("pivia-rewrite");
        expect(folderLabel("C:\\work\\app\\")).toBe("app");
        expect(folderLabel("/")).toBe("/");
        expect(folderLabel("")).toBe("Unknown directory");
    });

    it("groups unpinned sessions by folder, keeps pinned first, and expands collapsed folders during search", () => {
        const sessions: readonly SessionSummary[] = [
            makeSummary({ createdAtMs: 1_000, cwd: "/repo/alpha", id: "s1", name: "Older alpha" }),
            makeSummary({ createdAtMs: 3_000, cwd: "/repo/alpha", id: "s2", name: "Pinned alpha" }),
            makeSummary({ createdAtMs: 2_000, cwd: "/repo/beta", id: "s3", name: "Beta run" }),
        ];

        const base = buildSidebarModel({
            collapsedFolders: ["/repo/alpha"],
            pins: ["s2"],
            query: "",
            selectedId: "s3",
            sessions,
        });

        expect(base.total).toBe(3);
        expect(base.matched).toBe(3);
        expect(base.pinned.map((row) => row.id)).toEqual(["s2"]);
        expect(base.folders.map((folder) => ({ collapsed: folder.collapsed, cwd: folder.cwd }))).toEqual([
            { collapsed: false, cwd: "/repo/beta" },
            { collapsed: true, cwd: "/repo/alpha" },
        ]);
        expect(base.folders[0]?.sessions[0]?.selected).toBe(true);

        const filtered = buildSidebarModel({
            collapsedFolders: ["/repo/alpha"],
            pins: ["s2"],
            query: "older",
            selectedId: null,
            sessions,
        });

        expect(filtered.matched).toBe(1);
        expect(filtered.pinned).toEqual([]);
        expect(filtered.folders).toHaveLength(1);
        expect(filtered.folders[0]?.collapsed).toBe(false);
        expect(filtered.folders[0]?.sessions.map((row) => row.id)).toEqual(["s1"]);
    });

    it("maps runtimeState and attachedClients onto row status", () => {
        expect(sessionRowStatus({ attachedClients: 0, runtimeState: "idle" })).toEqual({
            kind: "idle",
        });
        expect(sessionRowStatus({ attachedClients: 1, runtimeState: "idle" })).toEqual({
            kind: "active",
            label: "Attached",
            state: "attached",
        });
        expect(sessionRowStatus({ attachedClients: 0, runtimeState: "streaming" })).toEqual({
            kind: "active",
            label: "Streaming",
            state: "streaming",
        });
    });

    it("collects unique non-empty working directories newest session first", () => {
        const cwds = collectKnownCwds([
            makeSummary({ createdAtMs: 1_000, cwd: "/repo/alpha", id: "s1" }),
            makeSummary({ createdAtMs: 3_000, cwd: "/repo/beta", id: "s2" }),
            makeSummary({ createdAtMs: 2_000, cwd: "/repo/alpha", id: "s3" }),
            makeSummary({ createdAtMs: 4_000, cwd: "   ", id: "s4" }),
        ]);

        expect(cwds).toEqual(["/repo/beta", "/repo/alpha"]);
    });
});
