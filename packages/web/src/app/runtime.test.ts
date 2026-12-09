import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";

import type { NormalizedHost } from "@/core/api";

import { createMemoryStateStorage } from "@/core/storage";

import { createAppRuntime } from "./runtime";

const HOST: NormalizedHost = {
    httpBaseUrl: "http://localhost:3000",
    wsUrl: "ws://localhost:3000/ws",
};

const SECOND_HOST: NormalizedHost = {
    httpBaseUrl: "http://localhost:4000",
    wsUrl: "ws://localhost:4000/ws",
};

describe("createAppRuntime", () => {
    it("reads host and token directly from ConnectionStore and marks unauthorized on 401", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockImplementation((input, init) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            if (url.endsWith("/api/fs/directories")) {
                const headers = new Headers(init?.headers);
                if (headers.get("Authorization") === "Bearer valid-token") {
                    return Promise.resolve(
                        new Response(JSON.stringify({ directories: [], parent: null, path: "/", truncated: false }), {
                            status: 200,
                        }),
                    );
                }
                return Promise.resolve(new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }));
            }
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
        });

        const runtime = createAppRuntime({
            autoRestore: false,
            connectionStorage: createMemoryStateStorage(),
            fetchImpl: fetchMock,
            workspaceStorage: createMemoryStateStorage(),
        });

        runtime.connection.store.setState({
            status: {
                auth: { kind: "token", token: "valid-token" },
                host: HOST,
                hostId: "host-1",
                phase: "connected",
                serverVersion: "0.1.0",
                socketStatus: "open",
            },
        });

        await expect(runtime.client.listDirectories()).resolves.toEqual({
            directories: [],
            parent: null,
            path: "/",
            truncated: false,
        });
        expect(runtime.connection.store.getState().status.phase).toBe("connected");

        runtime.connection.store.setState({
            status: {
                auth: { kind: "token", token: "expired-token" },
                host: HOST,
                hostId: "host-1",
                phase: "connected",
                serverVersion: "0.1.0",
                socketStatus: "open",
            },
        });

        await expect(runtime.client.listDirectories()).rejects.toMatchObject({ isUnauthorized: true });
        expect(runtime.connection.store.getState().status.phase).toBe("idle");

        runtime.dispose();
    });

    it("activates and resets host-scoped workspace and session pool on host transitions and disconnect", () => {
        const runtime = createAppRuntime({
            autoRestore: false,
            connectionStorage: createMemoryStateStorage(),
            workspaceStorage: createMemoryStateStorage(),
        });

        const activateHostSpy = vi.spyOn(runtime.workspace.actions, "activateHost");
        const resetConnectionSpy = vi.spyOn(runtime.workspace.actions, "resetConnectionState");
        const setActiveHostSpy = vi.spyOn(runtime.sessionPool, "setActiveHost");
        const disposePoolSpy = vi.spyOn(runtime.sessionPool, "dispose");
        const clearCacheSpy = vi.spyOn(runtime.cache, "clearAll").mockResolvedValue(undefined);

        // Connect to host-1
        runtime.connection.store.setState({
            status: {
                auth: { kind: "none" },
                host: HOST,
                hostId: "host-1",
                phase: "connected",
                serverVersion: "0.1.0",
                socketStatus: "open",
            },
        });

        expect(activateHostSpy).toHaveBeenCalledWith("host-1");
        expect(setActiveHostSpy).toHaveBeenCalledWith("host-1");
        expect(clearCacheSpy).not.toHaveBeenCalled();

        // Switch directly to host-2: resets previous host without wiping cross-host cache
        runtime.connection.store.setState({
            status: {
                auth: { kind: "none" },
                host: SECOND_HOST,
                hostId: "host-2",
                phase: "connected",
                serverVersion: "0.1.0",
                socketStatus: "open",
            },
        });

        expect(resetConnectionSpy).toHaveBeenCalledTimes(1);
        expect(disposePoolSpy).toHaveBeenCalledTimes(1);
        expect(clearCacheSpy).not.toHaveBeenCalled();
        expect(activateHostSpy).toHaveBeenLastCalledWith("host-2");
        expect(setActiveHostSpy).toHaveBeenLastCalledWith("host-2");

        // Disconnect to idle: tears down active host and clears cache
        runtime.connection.store.setState({
            status: { phase: "idle" },
        });

        expect(resetConnectionSpy).toHaveBeenCalledTimes(2);
        expect(disposePoolSpy).toHaveBeenCalledTimes(2);
        expect(clearCacheSpy).toHaveBeenCalledTimes(1);

        runtime.dispose();
    });

    it("reads pinned sessions directly from WorkspaceStore for AppCache and disposes idempotently", () => {
        const runtime = createAppRuntime({
            autoRestore: false,
            connectionStorage: createMemoryStateStorage(),
            workspaceStorage: createMemoryStateStorage(),
        });

        runtime.workspace.store.setState({
            pinsByHost: {
                "host-1": ["session-a"],
            },
        });

        expect(runtime.cache.status()).toEqual({ kind: "active" });

        runtime.dispose();
        runtime.dispose();
    });
});
