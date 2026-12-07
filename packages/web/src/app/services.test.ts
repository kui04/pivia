import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";

import type { NormalizedHost } from "@/core/api";

import { createAppServices } from "./services";

const HOST: NormalizedHost = {
    httpBaseUrl: "http://localhost:3000",
    wsUrl: "ws://localhost:3000/ws",
};

describe("createAppServices", () => {
    it("forwards host, token, and 401 unauthorized callbacks through bindConnection", async () => {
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

        const services = createAppServices({ fetchImpl: fetchMock });
        const onUnauthorized = vi.fn();
        let token: string | undefined = "valid-token";

        const unbind = services.bindConnection({
            getHost: () => HOST,
            getToken: () => token,
            onUnauthorized,
        });

        await expect(services.client.listDirectories()).resolves.toEqual({
            directories: [],
            parent: null,
            path: "/",
            truncated: false,
        });
        expect(onUnauthorized).not.toHaveBeenCalled();

        token = "expired-token";
        await expect(services.client.listDirectories()).rejects.toMatchObject({ isUnauthorized: true });
        expect(onUnauthorized).toHaveBeenCalledTimes(1);

        unbind();
        services.dispose();
    });

    it("keeps newer bindings intact when an earlier StrictMode cleanup runs", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValue(new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }));

        const services = createAppServices({ fetchImpl: fetchMock });
        const firstOnUnauthorized = vi.fn();
        const secondOnUnauthorized = vi.fn();

        const unbindFirst = services.bindConnection({
            getHost: () => HOST,
            getToken: () => "t1",
            onUnauthorized: firstOnUnauthorized,
        });
        const unbindSecond = services.bindConnection({
            getHost: () => HOST,
            getToken: () => "t2",
            onUnauthorized: secondOnUnauthorized,
        });

        // Stale cleanup must not clear the active binding.
        unbindFirst();

        await expect(services.client.listDirectories()).rejects.toMatchObject({ isUnauthorized: true });
        expect(firstOnUnauthorized).not.toHaveBeenCalled();
        expect(secondOnUnauthorized).toHaveBeenCalledTimes(1);

        unbindSecond();
        services.dispose();
    });

    it("forwards pinned sessions reader via bindPinnedSessions with identity-checked unbind", () => {
        const services = createAppServices();
        const pinsA = [{ hostId: "h1", sessionId: "s1" }];
        const pinsB = [{ hostId: "h2", sessionId: "s2" }];

        const unbindA = services.bindPinnedSessions(() => pinsA);
        const unbindB = services.bindPinnedSessions(() => pinsB);

        // Stale unbind does not clear pinsB; verify AppCache still initializes cleanly and unbindB releases.
        unbindA();
        expect(services.cache.status()).toEqual({ kind: "active" });

        unbindB();
        services.dispose();
    });
});
