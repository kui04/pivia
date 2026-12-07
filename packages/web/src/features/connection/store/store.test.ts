import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/core/api";
import { createMemoryStateStorage } from "@/core/storage";

import type { ConnectionClient } from "./types";

import { createConnectionStore, DEFAULT_CONNECTION_STORAGE_KEY } from "./store";

function createMockClient(overrides: Partial<ConnectionClient> = {}): {
    readonly client: ConnectionClient;
    readonly connectSocket: ReturnType<typeof vi.fn>;
    readonly disconnectSocket: ReturnType<typeof vi.fn>;
} {
    const connectSocket = vi.fn();
    const disconnectSocket = vi.fn();
    const client: ConnectionClient = {
        authStatus: vi.fn().mockResolvedValue({ authenticated: false, authRequired: true }),
        connectSocket,
        disconnectSocket,
        health: vi.fn().mockResolvedValue({ hostId: "host-1", status: "ok", version: "0.1.0" }),
        login: vi.fn().mockResolvedValue({ authenticated: true, token: "fresh-token" }),
        logout: vi.fn().mockResolvedValue({ authenticated: false }),
        ...overrides,
    };
    return { client, connectSocket, disconnectSocket };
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

describe("createConnectionStore", () => {
    it("rejects invalid host addresses without probing and clears errors while keeping host input", async () => {
        const { client } = createMockClient();
        const connection = createConnectionStore({ client, storage: createMemoryStateStorage() });

        await connection.actions.connectToHost("   ");

        expect(connection.store.getState().status).toEqual({
            failure: { field: "host", message: "Host address is required." },
            phase: "idle",
            prefillHost: "   ",
        });
        expect(client.health).not.toHaveBeenCalled();

        connection.actions.clearError();
        expect(connection.store.getState().status).toEqual({ phase: "idle", prefillHost: "   " });
    });

    it("connects directly when server authentication is disabled and returns to idle on signOut", async () => {
        const { client, connectSocket, disconnectSocket } = createMockClient({
            authStatus: vi.fn().mockResolvedValue({ authenticated: true, authRequired: false }),
        });
        const connection = createConnectionStore({
            client,
            nowMs: () => 1000,
            storage: createMemoryStateStorage(),
        });

        await connection.actions.connectToHost("localhost:3000");

        expect(connectSocket).toHaveBeenCalledTimes(1);
        expect(connection.store.getState()).toMatchObject({
            lastHostUrl: "http://localhost:3000",
            recentHosts: [{ httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 1000 }],
            status: {
                auth: { kind: "none" },
                host: {
                    httpBaseUrl: "http://localhost:3000",
                    wsUrl: "ws://localhost:3000/ws",
                },
                phase: "connected",
                serverVersion: "0.1.0",
                socketStatus: "closed",
            },
        });

        await connection.actions.signOut();
        expect(disconnectSocket).toHaveBeenCalledTimes(1);
        expect(connection.store.getState().status).toEqual({ phase: "idle" });
        expect(connection.store.getState().lastHostUrl).toBeNull();
    });

    it("handles empty password against auth-required server, 401/429 password errors, and login in one flow", async () => {
        const login = vi
            .fn<ConnectionClient["login"]>()
            .mockRejectedValueOnce(new ApiError(401, "Invalid password."))
            .mockRejectedValueOnce(new ApiError(429, "Too many login attempts.", 30))
            .mockResolvedValueOnce({ authenticated: true, token: "tok-1" });

        const { client, connectSocket } = createMockClient({ login });
        const connection = createConnectionStore({
            client,
            nowMs: () => 2000,
            storage: createMemoryStateStorage(),
        });

        await connection.actions.connectToHost("pivia.example.com");
        expect(connection.store.getState().status).toEqual({
            failure: { field: "password", message: "This server requires a password." },
            phase: "idle",
            prefillHost: "https://pivia.example.com",
        });

        await connection.actions.connectToHost("pivia.example.com", "bad");
        expect(connection.store.getState().status).toEqual({
            failure: { field: "password", message: "Invalid password." },
            phase: "idle",
            prefillHost: "https://pivia.example.com",
        });

        await connection.actions.connectToHost("pivia.example.com", "bad-again");
        expect(connection.store.getState().status).toEqual({
            failure: {
                field: "password",
                message: "Too many login attempts.",
                retryAfterSeconds: 30,
            },
            phase: "idle",
            prefillHost: "https://pivia.example.com",
        });

        await connection.actions.connectToHost("pivia.example.com", "good");
        expect(connectSocket).toHaveBeenCalledTimes(1);
        expect(connection.store.getState()).toMatchObject({
            lastHostUrl: "https://pivia.example.com",
            recentHosts: [
                {
                    httpBaseUrl: "https://pivia.example.com",
                    lastConnectedAtMs: 2000,
                    token: "tok-1",
                },
            ],
            status: {
                auth: { kind: "token", token: "tok-1" },
                host: {
                    httpBaseUrl: "https://pivia.example.com",
                    wsUrl: "wss://pivia.example.com/ws",
                },
                phase: "connected",
                serverVersion: "0.1.0",
                socketStatus: "closed",
            },
        });
    });

    it("restores saved tokens across restarts and clears stale tokens when rejected", async () => {
        const storage = createMemoryStateStorage();
        const firstMock = createMockClient();
        const firstStore = createConnectionStore({
            client: firstMock.client,
            nowMs: () => 100,
            storage,
        });

        await firstStore.actions.connectToHost("localhost:3000", "pw");

        const validMock = createMockClient({
            authStatus: vi.fn<ConnectionClient["authStatus"]>().mockImplementation((opts) => {
                expect(opts?.token).toBe("fresh-token");
                return Promise.resolve({ authenticated: true, authRequired: true });
            }),
        });
        const secondStore = createConnectionStore({ client: validMock.client, storage });
        await secondStore.actions.restoreLastHost();
        expect(secondStore.store.getState().status).toMatchObject({
            auth: { kind: "token", token: "fresh-token" },
            phase: "connected",
        });

        const staleMock = createMockClient({
            authStatus: vi.fn().mockResolvedValue({ authenticated: false, authRequired: true }),
        });
        const thirdStore = createConnectionStore({ client: staleMock.client, storage });
        await thirdStore.actions.restoreLastHost();
        expect(thirdStore.store.getState().status).toEqual({
            failure: { field: "password", message: "Session expired. Enter password to sign in." },
            phase: "idle",
            prefillHost: "http://localhost:3000",
        });
        expect(thirdStore.store.getState().recentHosts[0]?.token).toBeUndefined();
    });

    it("returns to idle with host failure when probing fails over the network", async () => {
        const { client } = createMockClient({
            health: vi.fn().mockRejectedValue(new Error("Failed to fetch")),
        });
        const connection = createConnectionStore({ client, storage: createMemoryStateStorage() });

        await connection.actions.connectToHost("localhost:3000");
        expect(connection.store.getState().status).toEqual({
            failure: { field: "host", message: "Failed to fetch" },
            phase: "idle",
            prefillHost: "http://localhost:3000",
        });
    });

    it("supports signOut, disconnect, and idempotent markUnauthorized with synchronous cleanup", async () => {
        const onDisconnected = vi.fn();
        const logoutDeferred = deferred<{ authenticated: false }>();
        const { client, disconnectSocket } = createMockClient({
            logout: vi.fn().mockReturnValueOnce(logoutDeferred.promise).mockRejectedValueOnce(new Error("offline")),
        });
        const connection = createConnectionStore({
            client,
            storage: createMemoryStateStorage(),
        });
        connection.store.subscribe(
            (state) => (state.status.phase === "connected" ? state.status.hostId : null),
            (nextHostId, prevHostId) => {
                if (prevHostId !== null && nextHostId === null) {
                    onDisconnected();
                }
            },
        );

        connection.actions.disconnect();
        expect(onDisconnected).not.toHaveBeenCalled();

        await connection.actions.connectToHost("localhost:3000", "pw");

        connection.actions.markUnauthorized();
        connection.actions.markUnauthorized();
        expect(disconnectSocket).toHaveBeenCalledTimes(1);
        expect(onDisconnected).toHaveBeenCalledTimes(1);
        expect(connection.store.getState().status).toEqual({
            failure: { field: "password", message: "Session expired. Please sign in again." },
            phase: "idle",
            prefillHost: "http://localhost:3000",
        });
        expect(connection.store.getState().recentHosts[0]?.token).toBeUndefined();

        await connection.actions.connectToHost("localhost:3000", "pw");
        const signOutPromise = connection.actions.signOut();
        expect(connection.store.getState().status).toEqual({
            phase: "idle",
            prefillHost: "http://localhost:3000",
        });
        expect(connection.store.getState().recentHosts[0]?.token).toBeUndefined();
        expect(onDisconnected).toHaveBeenCalledTimes(2);
        logoutDeferred.resolve({ authenticated: false });
        await signOutPromise;
        expect(client.logout).toHaveBeenCalledWith({
            baseUrl: "http://localhost:3000",
            token: "fresh-token",
        });

        await connection.actions.connectToHost("localhost:3000", "pw");
        await connection.actions.signOut();
        expect(connection.store.getState().status).toEqual({
            phase: "idle",
            prefillHost: "http://localhost:3000",
        });
        expect(onDisconnected).toHaveBeenCalledTimes(3);

        // Calling disconnect after signOut clears prefillHost and lastHostUrl without firing again.
        connection.actions.disconnect();
        expect(onDisconnected).toHaveBeenCalledTimes(3);
        expect(connection.store.getState().status).toEqual({ phase: "idle" });
        expect(connection.store.getState().lastHostUrl).toBeNull();
    });

    it("ignores stale responses when switching hosts mid-probe", async () => {
        const hostAHealth = deferred<{ hostId: string; status: "ok"; version: string }>();
        const hostBHealth = deferred<{ hostId: string; status: "ok"; version: string }>();

        const { client } = createMockClient({
            authStatus: vi.fn().mockResolvedValue({ authenticated: true, authRequired: false }),
            health: vi.fn<ConnectionClient["health"]>().mockImplementation((opts) => {
                if (opts?.baseUrl === "http://localhost:3001") {
                    return hostAHealth.promise;
                }
                return hostBHealth.promise;
            }),
        });
        const connection = createConnectionStore({ client, storage: createMemoryStateStorage() });

        const firstProbe = connection.actions.connectToHost("localhost:3001");
        const secondProbe = connection.actions.connectToHost("localhost:3002");

        hostBHealth.resolve({ hostId: "host-b", status: "ok", version: "2.0.0" });
        await secondProbe;

        hostAHealth.resolve({ hostId: "host-a", status: "ok", version: "1.0.0" });
        await firstProbe;

        expect(connection.store.getState().status).toMatchObject({
            host: { httpBaseUrl: "http://localhost:3002" },
            phase: "connected",
            serverVersion: "2.0.0",
        });
    });

    it("drops corrupt persisted entries and invalid token characters safely during hydration", () => {
        const storage = createMemoryStateStorage();
        storage.setItem(
            DEFAULT_CONNECTION_STORAGE_KEY,
            JSON.stringify({
                state: {
                    lastHostUrl: "ftp://bad.example",
                    recentHosts: [
                        { httpBaseUrl: "http://localhost:3000/", lastConnectedAtMs: 50, token: "ok_tok-1" },
                        { httpBaseUrl: "http://localhost:3001/", lastConnectedAtMs: 40, token: "bad token,comma" },
                        { httpBaseUrl: "javascript:alert(1)", lastConnectedAtMs: 99 },
                        "not-an-object",
                    ],
                },
                version: 1,
            }),
        );

        const { client } = createMockClient();
        const connection = createConnectionStore({ client, storage });

        expect(connection.store.getState().lastHostUrl).toBeNull();
        expect(connection.store.getState().recentHosts).toEqual([
            { httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 50, token: "ok_tok-1" },
            { httpBaseUrl: "http://localhost:3001", lastConnectedAtMs: 40 },
        ]);

        connection.actions.removeRecentHost("http://localhost:3000");
        expect(connection.store.getState().recentHosts).toEqual([
            { httpBaseUrl: "http://localhost:3001", lastConnectedAtMs: 40 },
        ]);
    });

    it("reconnects the socket only while connected", async () => {
        const { client, connectSocket } = createMockClient({
            authStatus: vi.fn().mockResolvedValue({ authenticated: true, authRequired: false }),
        });
        const connection = createConnectionStore({ client, storage: createMemoryStateStorage() });

        connection.actions.reconnectSocket();
        expect(connectSocket).not.toHaveBeenCalled();

        await connection.actions.connectToHost("localhost:3000");
        expect(connectSocket).toHaveBeenCalledTimes(1);

        connection.actions.reconnectSocket();
        expect(connectSocket).toHaveBeenCalledTimes(2);
    });
});
