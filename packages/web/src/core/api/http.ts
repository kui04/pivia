import type { HttpEndpoint, PathParams } from "@pivia/protocol";

import { buildEndpointUrl, HttpErrorResponseSchema } from "@pivia/protocol";
import { Value } from "typebox/value";

import { ApiError } from "./errors";

/** Typed HTTP requester bound to a dynamic host URL and bearer token source. */
export interface HttpClient {
    request<TResponse, TPattern extends string = string>(options: HttpRequestOptions<TPattern>): Promise<TResponse>;
}

/** Dependencies for {@link createHttpClient}. */
export interface HttpClientOptions {
    /** Custom `fetch` implementation for tests; defaults to `globalThis.fetch`. */
    readonly fetchImpl?: typeof fetch | undefined;
    /** Returns the active server HTTP base URL when no per-call override is passed. */
    readonly getBaseUrl: () => string | undefined;
    /** Returns the active bearer token when no per-call override is passed. */
    readonly getToken?: (() => string | undefined) | undefined;
    /** Invoked when a protected endpoint responds with `401`. */
    readonly onUnauthorized?: (() => void) | undefined;
}

/** Per-request parameters for {@link HttpClient.request}. */
export interface HttpRequestOptions<TPattern extends string = string> {
    /** Probe a candidate host URL before committing it as the active connection. */
    readonly baseUrlOverride?: string | undefined;
    readonly body?: unknown;
    readonly endpoint: HttpEndpoint<TPattern>;
    readonly params?: PathParams<TPattern> | undefined;
    readonly query?: Readonly<Record<string, string | undefined>> | undefined;
    readonly signal?: AbortSignal | undefined;
    /** Explicit bearer token for one request (required when sending auth on a public endpoint). */
    readonly tokenOverride?: string | undefined;
}

/** Create a typed HTTP client that targets the server's `@pivia/protocol` endpoints. */
export function createHttpClient(options: HttpClientOptions): HttpClient {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;

    return {
        async request<TResponse, TPattern extends string = string>(
            requestOptions: HttpRequestOptions<TPattern>,
        ): Promise<TResponse> {
            const baseUrl = requestOptions.baseUrlOverride ?? options.getBaseUrl();
            if (baseUrl === undefined || baseUrl.length === 0) {
                throw new Error("No host URL is configured.");
            }

            const search = new URLSearchParams();
            if (requestOptions.query !== undefined) {
                for (const [key, value] of Object.entries(requestOptions.query)) {
                    if (value !== undefined) {
                        search.set(key, value);
                    }
                }
            }

            const pathWithQuery = buildEndpointUrl(
                requestOptions.endpoint,
                (requestOptions.params ?? {}) as PathParams<TPattern>,
                search.size > 0 ? search : undefined,
            );
            const url = `${baseUrl.replace(/\/+$/, "")}${pathWithQuery}`;

            const headers = new Headers({ Accept: "application/json" });
            // Public endpoints (health, login, status, logout) do not implicitly attach the ambient
            // token; callers pass `tokenOverride` explicitly when checking or revoking a token.
            const token =
                requestOptions.tokenOverride ??
                (!requestOptions.endpoint.public && requestOptions.baseUrlOverride === undefined
                    ? options.getToken?.()
                    : undefined);
            if (token !== undefined && token.length > 0) {
                headers.set("Authorization", `Bearer ${token}`);
            }

            let serializedBody: string | undefined;
            if (requestOptions.body !== undefined) {
                headers.set("Content-Type", "application/json");
                serializedBody = JSON.stringify(requestOptions.body);
            }

            const response = await fetchImpl(url, {
                headers,
                method: requestOptions.endpoint.method,
                ...(serializedBody === undefined ? {} : { body: serializedBody }),
                ...(requestOptions.signal === undefined ? {} : { signal: requestOptions.signal }),
            });

            if (!response.ok) {
                const message = await readErrorMessage(response);
                const retryAfterSeconds = response.status === 429 ? readRetryAfterSeconds(response) : undefined;
                if (
                    response.status === 401 &&
                    !requestOptions.endpoint.public &&
                    requestOptions.baseUrlOverride === undefined &&
                    baseUrl === options.getBaseUrl() &&
                    token === options.getToken?.()
                ) {
                    options.onUnauthorized?.();
                }
                throw new ApiError(response.status, message, retryAfterSeconds);
            }

            if (response.status === 204) {
                return undefined as TResponse;
            }

            return readResponseBody<TResponse, TPattern>(response, requestOptions.endpoint);
        },
    };
}

/** Extract the protocol `{ message }` error envelope; any other body falls back to HTTP status text. */
async function readErrorMessage(response: Response): Promise<string> {
    try {
        const text = await response.text();
        if (text.length > 0) {
            const parsed: unknown = JSON.parse(text);
            // The schema admits an empty message, but empty text tells the user less than the status does.
            if (Value.Check(HttpErrorResponseSchema, parsed) && parsed.message.length > 0) {
                return parsed.message;
            }
        }
    } catch {
        // Non-JSON error bodies (e.g. reverse proxy 502 HTML) fall through to status text.
    }
    return response.statusText.length > 0 ? response.statusText : `Request failed with status ${response.status}.`;
}

/**
 * Read and check the body of a successful response.
 *
 * The server serializes with the endpoint response schema, so a body that does not pass it means
 * the two sides disagree about the protocol. Only success statuses reach this function.
 */
async function readResponseBody<TResponse, TPattern extends string>(
    response: Response,
    endpoint: HttpEndpoint<TPattern>,
): Promise<TResponse> {
    const schema = endpoint.schema.response[response.status];
    let body: unknown;
    try {
        body = JSON.parse(await response.text()) as unknown;
    } catch {
        throw unexpectedResponse(endpoint);
    }
    if (schema === undefined || !Value.Check(schema, body)) {
        throw unexpectedResponse(endpoint);
    }
    // The caller names the response type; the schema above is the runtime half of that contract.
    return body as TResponse;
}

/** Parse a whole-second `Retry-After` header into a positive integer when present. */
function readRetryAfterSeconds(response: Response): number | undefined {
    const raw = response.headers.get("Retry-After")?.trim();
    if (raw === undefined || !/^\d+$/.test(raw)) {
        return undefined;
    }
    const seconds = Number(raw);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

/** Describe a response that the endpoint schema cannot explain. */
function unexpectedResponse(endpoint: { readonly method: string; readonly path: string }): Error {
    return new Error(`${endpoint.method} ${endpoint.path} returned a response that does not match the Pivia protocol.`);
}
