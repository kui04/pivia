import type { SessionSummary } from "@pivia/protocol";

import { describe, expect, it, vi } from "vitest";

import type { CachedCatalogSnapshot, CacheReadResult, CatalogCache } from "@/core/cache";

import { createMemoryStateStorage } from "@/core/storage";

import { createWorkspaceStore, DEFAULT_WORKSPACE_STORAGE_KEY } from "./store";

function createMockCatalogCache(overrides: Partial<CatalogCache> = {}): CatalogCache {
    return {
        read: vi.fn().mockResolvedValue({ kind: "miss" }),
        removeSession: vi.fn().mockResolvedValue(undefined),
        replaceSnapshot: vi.fn().mockResolvedValue({ sessions: [], updatedAtMs: 0 }),
        upsertSession: vi.fn().mockResolvedValue(undefined),
        ...overrides,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, reject, resolve };
}

function makeSummary(id: string): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 1000,
        cwd: "/repo",
        firstMessage: `hello-${id}`,
        id,
        name: null,
        runtimeState: "idle",
    };
}

describe("createWorkspaceStore", () => {
    it("hydrates cached catalog from IndexedDB and upgrades to live on snapshot", async () => {
        const replaceSnapshot = vi.fn().mockResolvedValue({ sessions: [], updatedAtMs: 0 });
        const cache = createMockCatalogCache({
            read: vi.fn().mockResolvedValue({
                kind: "hit",
                value: { sessions: [makeSummary("cached-1")], updatedAtMs: 500 },
            }),
            replaceSnapshot,
        });
        const workspace = createWorkspaceStore({ cache, storage: createMemoryStateStorage() });

        await workspace.actions.activateHost("host-1");
        expect(workspace.store.getState().sync).toEqual({ kind: "cached", updatedAtMs: 500 });
        expect(workspace.store.getState().sessions.map((s) => s.id)).toEqual(["cached-1"]);

        workspace.actions.applyStreamMessage({
            snapshot: { sessions: [makeSummary("live-1")], updatedAtMs: 900 },
            type: "catalog:snapshot",
        });

        expect(workspace.store.getState().sync).toEqual({ kind: "live", updatedAtMs: 900 });
        expect(workspace.store.getState().sessions.map((s) => s.id)).toEqual(["live-1"]);
        expect(replaceSnapshot).toHaveBeenCalledWith("host-1", {
            sessions: [makeSummary("live-1")],
            updatedAtMs: 900,
        });
    });

    it("ignores stale cache hydration when a live snapshot arrives first or host changes", async () => {
        const pendingRead = deferred<CacheReadResult<CachedCatalogSnapshot>>();
        const cache = createMockCatalogCache({
            read: vi.fn().mockReturnValue(pendingRead.promise),
        });
        const workspace = createWorkspaceStore({ cache, storage: createMemoryStateStorage() });

        const hydratePromise = workspace.actions.activateHost("host-1");
        workspace.actions.applyStreamMessage({
            snapshot: { sessions: [makeSummary("live-1")], updatedAtMs: 900 },
            type: "catalog:snapshot",
        });

        pendingRead.resolve({
            kind: "hit",
            value: { sessions: [makeSummary("stale-cached")], updatedAtMs: 100 },
        });
        await hydratePromise;

        expect(workspace.store.getState().sync).toEqual({ kind: "live", updatedAtMs: 900 });
        expect(workspace.store.getState().sessions.map((s) => s.id)).toEqual(["live-1"]);
    });

    it("persists only pinsByHost in storage and preserves pins across resetConnectionState", () => {
        const storage = createMemoryStateStorage();
        const workspace = createWorkspaceStore({ storage });

        workspace.actions.togglePin("host-1", "s1");
        workspace.actions.setQuery("auth");
        workspace.actions.resetConnectionState();

        expect(workspace.store.getState().query).toBe("");
        expect(workspace.store.getState().pinsByHost).toEqual({ "host-1": ["s1"] });

        const raw = storage.getItem(DEFAULT_WORKSPACE_STORAGE_KEY);
        expect(typeof raw).toBe("string");
        expect(JSON.parse(raw as string)).toEqual({
            state: { pinsByHost: { "host-1": ["s1"] } },
            version: 1,
        });
    });
});
