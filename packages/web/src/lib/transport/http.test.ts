import { describe, expect, it, vi } from "vitest";

import { ApiClientError, createApiClient, type FetchLike } from "./http";

interface SeenRequest {
    readonly init: RequestInit | undefined;
    readonly url: string;
}

function errorResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        headers: { "Content-Type": "application/json", ...headers },
        status,
    });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json", ...headers },
        status,
    });
}

function recordingFetch(response: Response): { calls: SeenRequest[]; fetch: FetchLike } {
    const calls: SeenRequest[] = [];
    const fetchImpl: FetchLike = (input, init) => {
        calls.push({ init, url: urlString(input) });
        return Promise.resolve(response);
    };
    return { calls, fetch: fetchImpl };
}

/** Reads the URL the client passed, without stringifying a Request object. */
function urlString(input: RequestInfo | URL): string {
    if (typeof input === "string") {
        return input;
    }
    return input instanceof URL ? input.href : input.url;
}

const EMPTY_CATALOG = { cursor: { epoch: "epoch-1", seq: 0 }, sessions: [], updatedAtMs: 0 };

describe("createApiClient", () => {
    it("sends same-origin requests and returns the typed health response", async () => {
        const { calls, fetch } = recordingFetch(jsonResponse({ status: "ok", version: "0.1.0" }));
        const client = createApiClient({ fetch });

        const health = await client.getHealth();

        expect(health).toEqual({ status: "ok", version: "0.1.0" });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe("/api/health");
        expect(calls[0]?.init).toMatchObject({ credentials: "same-origin", method: "GET" });
    });

    it("prefixes the paths with a configured base URL", async () => {
        const { calls, fetch } = recordingFetch(jsonResponse(EMPTY_CATALOG));
        const client = createApiClient({ baseUrl: "https://example.test/", fetch });

        await client.listSessions();

        expect(calls[0]?.url).toBe("https://example.test/api/sessions");
    });

    it("parses the authentication status", async () => {
        const { fetch } = recordingFetch(jsonResponse({ authenticated: false, authRequired: true }));
        const client = createApiClient({ fetch });

        await expect(client.getAuthStatus()).resolves.toEqual({ authenticated: false, authRequired: true });
    });

    it("posts the login body as JSON and resolves the login response", async () => {
        const { calls, fetch } = recordingFetch(jsonResponse({ authenticated: true }));
        const client = createApiClient({ fetch });

        const response = await client.login("correct horse");

        expect(response).toEqual({ authenticated: true });
        expect(calls[0]?.init).toMatchObject({ credentials: "same-origin", method: "POST" });
        expect(calls[0]?.init?.headers).toEqual({ Accept: "application/json", "Content-Type": "application/json" });
        expect(calls[0]?.init?.body).toBe(JSON.stringify({ password: "correct horse" }));
    });

    it("omits Content-Type on bodyless requests so Fastify does not reject them", async () => {
        const { calls, fetch } = recordingFetch(jsonResponse({ authenticated: false }));
        const client = createApiClient({ fetch });

        await client.logout();

        expect(calls[0]?.init?.headers).toEqual({ Accept: "application/json" });
    });

    it("parses the session catalog", async () => {
        const { fetch } = recordingFetch(jsonResponse(EMPTY_CATALOG));
        const client = createApiClient({ fetch });

        await expect(client.listSessions()).resolves.toEqual(EMPTY_CATALOG);
    });

    it("notifies the unauthorized handler for a protected 401 and keeps the error", async () => {
        const { fetch } = recordingFetch(
            errorResponse(401, { error: "unauthorized", message: "Authentication required." }),
        );
        const onUnauthorized = vi.fn();
        const client = createApiClient({ fetch, onUnauthorized });

        await expect(client.listSessions()).rejects.toMatchObject({
            code: "unauthorized",
            message: "Authentication required.",
            status: 401,
        });
        expect(onUnauthorized).toHaveBeenCalledOnce();
    });

    it("does not notify the unauthorized handler for a public 401", async () => {
        const { fetch } = recordingFetch(
            errorResponse(401, { error: "unauthorized", message: "Authentication required." }),
        );
        const onUnauthorized = vi.fn();
        const client = createApiClient({ fetch, onUnauthorized });

        await expect(client.getAuthStatus()).rejects.toBeInstanceOf(ApiClientError);
        expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it("detaches the unauthorized handler", async () => {
        const { fetch } = recordingFetch(
            errorResponse(401, { error: "unauthorized", message: "Authentication required." }),
        );
        const onUnauthorized = vi.fn();
        const client = createApiClient({ fetch, onUnauthorized });

        const detach = client.setUnauthorizedHandler(null);
        detach();
        await expect(client.listSessions()).rejects.toBeInstanceOf(ApiClientError);

        expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it("uses the error envelope code and message", async () => {
        const { fetch } = recordingFetch(errorResponse(400, { error: "invalid_request", message: "Bad input." }));
        const client = createApiClient({ fetch });

        await expect(client.login("")).rejects.toMatchObject({
            code: "invalid_request",
            message: "Bad input.",
            status: 400,
        });
    });

    it("reads Retry-After seconds from a rate limit answer", async () => {
        const { fetch } = recordingFetch(
            errorResponse(429, { error: "rate_limited", message: "Too many attempts." }, { "Retry-After": "30" }),
        );
        const client = createApiClient({ fetch });

        await expect(client.login("wrong")).rejects.toMatchObject({
            code: "rate_limited",
            retryAfterSeconds: 30,
            status: 429,
        });
    });

    it("falls back to the status when the error body is not an envelope", async () => {
        const { fetch } = recordingFetch(errorResponse(404, "missing"));
        const client = createApiClient({ fetch });

        await expect(client.listSessions()).rejects.toMatchObject({
            code: "not_found",
            message: "Request failed with status 404.",
            status: 404,
        });
    });

    it("rejects an invalid success payload", async () => {
        const { fetch } = recordingFetch(jsonResponse({ authRequired: true }));
        const client = createApiClient({ fetch });

        await expect(client.getAuthStatus()).rejects.toMatchObject({
            code: "internal_error",
            message: "The server returned an invalid response payload for /api/auth/status.",
            status: 200,
        });
    });

    it("turns a network failure into a status 0 error with the original cause", async () => {
        const cause = new Error("offline");
        const fetch: FetchLike = () => Promise.reject(cause);
        const client = createApiClient({ fetch });

        await expect(client.getHealth()).rejects.toMatchObject({
            cause,
            code: "internal_error",
            message: "Cannot reach the server.",
            status: 0,
        });
    });
});
