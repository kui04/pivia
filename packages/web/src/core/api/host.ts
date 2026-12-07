import { WS_ENDPOINTS } from "@pivia/protocol";

/** Normalized HTTP and WebSocket base endpoints derived from a user-supplied host address. */
export interface NormalizedHost {
    /** HTTP origin plus optional base path, without a trailing slash. */
    readonly httpBaseUrl: string;
    /** Full WebSocket URL targeting the multiplexed `/ws` endpoint. */
    readonly wsUrl: string;
}

/** Validation result returned by {@link parseHostAddress}. */
export type ParseHostResult =
    { readonly host: NormalizedHost; readonly ok: true } | { readonly ok: false; readonly reason: string };

const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//;
const LOOPBACK_AUTHORITY_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

/**
 * Normalize a user-entered `hostaddr` into HTTP and WebSocket URLs.
 *
 * Throws an `Error` with a user-facing reason when the input is invalid; prefer
 * {@link parseHostAddress} in form validation.
 */
export function normalizeHostAddress(raw: string): NormalizedHost {
    const result = parseHostAddress(raw);
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.host;
}

/**
 * Parse and validate a `hostaddr` entered by the user.
 *
 * When the scheme is omitted, loopback addresses (`localhost`, `127.0.0.1`, `[::1]`) default to
 * `http://` and all other hosts default to `https://` so a static HTTPS PWA can reach both local
 * development servers and TLS-terminated remote hosts without mixed-content errors.
 */
export function parseHostAddress(raw: string): ParseHostResult {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return { ok: false, reason: "Host address is required." };
    }

    const candidate = EXPLICIT_SCHEME_RE.test(trimmed) ? trimmed : `${defaultSchemeFor(trimmed)}://${trimmed}`;

    let parsed: URL;
    try {
        parsed = new URL(candidate);
    } catch {
        return { ok: false, reason: "Invalid host address." };
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, reason: "Host address must use http:// or https://." };
    }
    if (parsed.username !== "" || parsed.password !== "") {
        return { ok: false, reason: "Host address must not include credentials." };
    }
    if (parsed.search !== "" || parsed.hash !== "") {
        return { ok: false, reason: "Host address must not include query parameters or fragments." };
    }
    if (parsed.hostname === "") {
        return { ok: false, reason: "Host address must include a hostname." };
    }

    const basePath = parsed.pathname.replace(/\/+$/, "");
    const httpBaseUrl = `${parsed.origin}${basePath}`;
    const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProtocol}//${parsed.host}${basePath}${WS_ENDPOINTS.client.path}`;

    return {
        host: { httpBaseUrl, wsUrl },
        ok: true,
    };
}

/** Pick `http` for loopback hosts when no scheme was specified, and `https` otherwise. */
function defaultSchemeFor(input: string): "http" | "https" {
    const authority = input.split(/[/?#]/, 1)[0] ?? "";
    return LOOPBACK_AUTHORITY_RE.test(authority) ? "http" : "https";
}
