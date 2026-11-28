import type {
    ApiErrorCode,
    ApiErrorResponse,
    AuthLoginResponse,
    AuthLogoutResponse,
    AuthStatusResponse,
    HealthResponse,
    HttpEndpointMeta,
    HttpMethod,
    JsonDecoder,
    SessionListResponse,
} from "@pivia/protocol";

import {
    HTTP_ENDPOINTS,
    isRecord,
    parseAuthLoginResponse,
    parseAuthLogoutResponse,
    parseAuthStatusResponse,
    parseHealthResponse,
    parseSessionListResponse,
} from "@pivia/protocol";

import { Log } from "../log";

/** HTTP operations used by the auth store and the workspace shell. */
export interface ApiClient {
    getAuthStatus(): Promise<AuthStatusResponse>;
    getHealth(): Promise<HealthResponse>;
    listSessions(): Promise<SessionListResponse>;
    login(password: string): Promise<AuthLoginResponse>;
    logout(): Promise<AuthLogoutResponse>;
    /** Registers or clears the callback for `401` responses from protected endpoints and returns a disposer. */
    setUnauthorizedHandler(handler: (() => void) | null): () => void;
}

/** Initial values for {@link ApiClientError}. */
export interface ApiClientErrorInit {
    readonly cause?: unknown;
    readonly code: ApiErrorCode;
    readonly message: string;
    /** Seconds from a `429` response `Retry-After` header. */
    readonly retryAfterSeconds?: number | undefined;
    /** HTTP status, or `0` when no response arrived. */
    readonly status: number;
}

/** Options for {@link createApiClient}. */
export interface ApiClientOptions {
    /** Origin or prefix before every API path. Defaults to the current origin. */
    readonly baseUrl?: string | undefined;
    /** Request implementation. Defaults to the global `fetch`. */
    readonly fetch?: FetchLike | undefined;
    /**
     * Called when a protected endpoint answers `401`, so the auth store can drop to the
     * unauthenticated phase without every caller inspecting the error.
     */
    readonly onUnauthorized?: (() => void) | undefined;
}

/** A `fetch` implementation; injectable so unit tests do not open a network. */
export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * One failed API request.
 *
 * The `code` always uses the wire `ApiErrorCode` union. A response without a valid envelope
 * gets a fallback code from its status, so callers never have to parse the body themselves.
 */
export class ApiClientError extends Error {
    readonly code: ApiErrorCode;
    readonly retryAfterSeconds: number | undefined;
    readonly status: number;

    constructor(init: ApiClientErrorInit) {
        super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
        this.name = "ApiClientError";
        this.code = init.code;
        this.retryAfterSeconds = init.retryAfterSeconds;
        this.status = init.status;
    }
}

const API_ERROR_CODES: ReadonlySet<string> = new Set<ApiErrorCode>([
    "directory_not_found",
    "internal_error",
    "invalid_credentials",
    "invalid_request",
    "not_found",
    "rate_limited",
    "unauthorized",
]);

const ACCEPT_HEADERS: Readonly<Record<string, string>> = {
    Accept: "application/json",
};

const JSON_HEADERS: Readonly<Record<string, string>> = {
    ...ACCEPT_HEADERS,
    "Content-Type": "application/json",
};

/**
 * Creates the typed HTTP client for `/api/*`.
 *
 * Every request uses `credentials: "same-origin"` so the server's opaque session cookie travels
 * with it. A network failure becomes an {@link ApiClientError} with status `0`, because callers
 * should handle one error shape whether the server answered or could not be reached.
 */
export function createApiClient(options: ApiClientOptions = {}): ApiClient {
    const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    const baseUrl = options.baseUrl ?? "";
    let unauthorizedHandler = options.onUnauthorized;

    const notifyUnauthorized = (): void => {
        if (unauthorizedHandler === undefined) {
            return;
        }
        try {
            unauthorizedHandler();
        } catch (error) {
            // A broken listener must not replace the request error the caller is about to see.
            Log.warn("The unauthorized handler failed", error);
        }
    };

    const request = async <T>(
        endpoint: HttpEndpointMeta<HttpMethod, boolean>,
        path: string,
        init: Omit<RequestInit, "method">,
        decode: JsonDecoder<T>,
    ): Promise<T> => {
        let response: Response;
        try {
            response = await fetchImpl(joinUrl(baseUrl, path), {
                ...init,
                credentials: "same-origin",
                method: endpoint.method,
            });
        } catch (cause) {
            throw new ApiClientError({
                cause,
                code: "internal_error",
                message: "Cannot reach the server.",
                status: 0,
            });
        }

        if (response.status === 401 && !endpoint.public) {
            notifyUnauthorized();
        }

        if (!response.ok) {
            const body = await readBody(response);
            const retry = retryAfterSeconds(response);
            if (isApiErrorResponse(body)) {
                throw new ApiClientError({
                    code: body.error,
                    message: body.message,
                    retryAfterSeconds: retry,
                    status: response.status,
                });
            }
            throw new ApiClientError({
                code: fallbackCode(response.status),
                message: fallbackMessage(response),
                retryAfterSeconds: retry,
                status: response.status,
            });
        }

        const body = await readBody(response);
        if (body === undefined) {
            throw new ApiClientError({
                code: "internal_error",
                message: "The server returned an empty response.",
                status: response.status,
            });
        }
        const parsed = decode(body);
        if (parsed === null) {
            throw new ApiClientError({
                code: "internal_error",
                message: `The server returned an invalid response payload for ${pathnameOf(path)}.`,
                status: response.status,
            });
        }
        return parsed;
    };

    return {
        getAuthStatus: () =>
            request<AuthStatusResponse>(
                HTTP_ENDPOINTS.authStatus,
                HTTP_ENDPOINTS.authStatus.buildPath(),
                { headers: ACCEPT_HEADERS },
                parseAuthStatusResponse,
            ),
        getHealth: () =>
            request<HealthResponse>(
                HTTP_ENDPOINTS.health,
                HTTP_ENDPOINTS.health.buildPath(),
                { headers: ACCEPT_HEADERS },
                parseHealthResponse,
            ),
        listSessions: () =>
            request<SessionListResponse>(
                HTTP_ENDPOINTS.listSessions,
                HTTP_ENDPOINTS.listSessions.buildPath(),
                { headers: ACCEPT_HEADERS },
                parseSessionListResponse,
            ),
        login: (password) =>
            request<AuthLoginResponse>(
                HTTP_ENDPOINTS.authLogin,
                HTTP_ENDPOINTS.authLogin.buildPath(),
                {
                    body: JSON.stringify({ password }),
                    headers: JSON_HEADERS,
                },
                parseAuthLoginResponse,
            ),
        logout: () =>
            request<AuthLogoutResponse>(
                HTTP_ENDPOINTS.authLogout,
                HTTP_ENDPOINTS.authLogout.buildPath(),
                { headers: ACCEPT_HEADERS },
                parseAuthLogoutResponse,
            ),
        setUnauthorizedHandler: (handler) => {
            const next = handler ?? undefined;
            unauthorizedHandler = next;
            return () => {
                if (next !== undefined && unauthorizedHandler === next) {
                    unauthorizedHandler = undefined;
                }
            };
        },
    };
}

function fallbackCode(status: number): ApiErrorCode {
    switch (status) {
        case 400:
            return "invalid_request";
        case 401:
            return "unauthorized";
        case 404:
            return "not_found";
        case 429:
            return "rate_limited";
        default:
            return "internal_error";
    }
}

function fallbackMessage(response: Response): string {
    const statusText = response.statusText.trim();
    return statusText === ""
        ? `Request failed with status ${String(response.status)}.`
        : `${String(response.status)} ${statusText}`;
}

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
    return (
        isRecord(value) &&
        typeof value.error === "string" &&
        API_ERROR_CODES.has(value.error) &&
        typeof value.message === "string"
    );
}

function joinUrl(baseUrl: string, path: string): string {
    return baseUrl === "" ? path : `${baseUrl.replace(/\/+$/u, "")}${path}`;
}

function pathnameOf(path: string): string {
    const queryIndex = path.indexOf("?");
    return queryIndex === -1 ? path : path.slice(0, queryIndex);
}

/** Reads a JSON body without letting a malformed or empty body hide the HTTP status. */
async function readBody(response: Response): Promise<unknown> {
    let text: string;
    try {
        text = await response.text();
    } catch {
        return undefined;
    }
    if (text.trim() === "") {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
}

/** Parses `Retry-After` seconds; a missing or non-numeric header yields `undefined`. */
function retryAfterSeconds(response: Response): number | undefined {
    const header = response.headers.get("Retry-After");
    if (header === null) {
        return undefined;
    }
    const trimmed = header.trim();
    if (!/^\d+$/u.test(trimmed)) {
        return undefined;
    }
    const value = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(value) ? value : undefined;
}
