import { HTTP_ENDPOINTS } from "@pivia/protocol";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "./errors";
import { createHttpClient } from "./http";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json", ...init.headers },
        status: init.status ?? 200,
        statusText: init.statusText ?? "",
    });
}

describe("createHttpClient", () => {
    it("attaches Bearer token, encodes path params and query, and skips undefined query keys", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
            jsonResponse({
                entries: { data: [], mode: "inline" },
                entriesVersion: "v1",
                leafId: null,
                mode: "full",
            }),
        );

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000/",
            getToken: () => "tok-123",
        });

        await client.request({
            endpoint: HTTP_ENDPOINTS.sessionTranscript,
            params: { id: "a/b" },
            query: { entriesVersion: undefined, since: "e1" },
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe("http://localhost:3000/api/sessions/a%2Fb/transcript?since=e1");
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("Bearer tok-123");
        expect(headers.get("Accept")).toBe("application/json");
    });

    it("omits ambient token on public endpoints unless tokenOverride is explicitly provided", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockImplementation(() => Promise.resolve(jsonResponse({ authenticated: true, authRequired: true })));

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "https://active.example",
            getToken: () => "old-token",
        });

        await client.request({
            baseUrlOverride: "https://probe.example",
            endpoint: HTTP_ENDPOINTS.authStatus,
        });

        const [probeUrl, probeInit] = fetchMock.mock.calls[0]!;
        expect(probeUrl).toBe("https://probe.example/api/auth/status");
        expect(new Headers(probeInit?.headers).has("Authorization")).toBe(false);

        await client.request({
            baseUrlOverride: "https://probe.example",
            endpoint: HTTP_ENDPOINTS.authStatus,
            tokenOverride: "probe-token",
        });

        const [, tokenInit] = fetchMock.mock.calls[1]!;
        expect(new Headers(tokenInit?.headers).get("Authorization")).toBe("Bearer probe-token");
    });

    it("parses JSON error envelopes and Retry-After on 429", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
            jsonResponse(
                { message: "Too many login attempts." },
                {
                    headers: { "Retry-After": "42" },
                    status: 429,
                },
            ),
        );

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        let caught: unknown;
        try {
            await client.request({
                body: { password: "bad" },
                endpoint: HTTP_ENDPOINTS.authLogin,
            });
        } catch (error) {
            caught = error;
        }

        expect(caught).toBeInstanceOf(ApiError);
        const apiError = caught as ApiError;
        expect(apiError.status).toBe(429);
        expect(apiError.isRateLimited).toBe(true);
        expect(apiError.isUnauthorized).toBe(false);
        expect(apiError.retryAfterSeconds).toBe(42);
        expect(apiError.message).toBe("Too many login attempts.");
    });

    it("fires onUnauthorized on 401 for protected endpoints only", async () => {
        const onUnauthorized = vi.fn();
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(jsonResponse({ message: "Invalid password." }, { status: 401 }))
            .mockResolvedValueOnce(jsonResponse({ message: "Authentication required." }, { status: 401 }));

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
            onUnauthorized,
        });

        await expect(
            client.request({ body: { password: "wrong" }, endpoint: HTTP_ENDPOINTS.authLogin }),
        ).rejects.toMatchObject({ isUnauthorized: true, status: 401 });
        expect(onUnauthorized).not.toHaveBeenCalled();

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.fsDirectories })).rejects.toMatchObject({
            isUnauthorized: true,
            status: 401,
        });
        expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });

    it("does not leak active token on baseUrlOverride and ignores stale 401 responses", async () => {
        const onUnauthorized = vi.fn();
        let activeBaseUrl = "https://host-a.example";
        let activeToken: string | undefined = "tok-a";

        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(jsonResponse({ hostId: "host-1", status: "ok", version: "1.0.0" }))
            .mockImplementationOnce(() => {
                // Switch active host while the request to host-a is still in flight.
                activeBaseUrl = "https://host-b.example";
                activeToken = "tok-b";
                return Promise.resolve(jsonResponse({ message: "Expired" }, { status: 401 }));
            });

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => activeBaseUrl,
            getToken: () => activeToken,
            onUnauthorized,
        });

        await client.request({
            baseUrlOverride: "https://other.example",
            endpoint: HTTP_ENDPOINTS.health,
        });
        expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).has("Authorization")).toBe(false);

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.fsDirectories })).rejects.toMatchObject({
            status: 401,
        });
        expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it("handles 204 responses and non-JSON error bodies", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(
                new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }),
            );

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        await expect(client.request<undefined>({ endpoint: HTTP_ENDPOINTS.health })).resolves.toBeUndefined();
        await expect(client.request({ endpoint: HTTP_ENDPOINTS.health })).rejects.toMatchObject({
            message: "Bad Gateway",
            status: 502,
        });
    });

    it("falls back to the HTTP status text when the error body is not a protocol error envelope", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValue(
                jsonResponse(
                    { error: "Unauthorized", message: "Token expired", statusCode: 401 },
                    { status: 401, statusText: "Unauthorized" },
                ),
            );

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.health })).rejects.toMatchObject({
            message: "Unauthorized",
            status: 401,
        });
    });

    it("falls back to the HTTP status text when the error envelope message is empty", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValue(jsonResponse({ message: "" }, { status: 503, statusText: "Service Unavailable" }));

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.health })).rejects.toMatchObject({
            message: "Service Unavailable",
            status: 503,
        });
    });

    it("rejects a successful response that does not match the endpoint schema", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ status: "ok" }));

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.health })).rejects.toThrow(
            "GET /api/health returned a response that does not match the Pivia protocol.",
        );
    });

    it("rejects a successful response that is not JSON", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("<html>Ok</html>", { status: 200 }));

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.health })).rejects.toThrow(
            "GET /api/health returned a response that does not match the Pivia protocol.",
        );
    });

    it("rejects a success status the endpoint does not declare", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValue(jsonResponse({ hostId: "host-1", status: "ok", version: "0.1.0" }, { status: 202 }));

        const client = createHttpClient({
            fetchImpl: fetchMock,
            getBaseUrl: () => "http://localhost:3000",
        });

        await expect(client.request({ endpoint: HTTP_ENDPOINTS.health })).rejects.toThrow(
            "GET /api/health returned a response that does not match the Pivia protocol.",
        );
    });
});
