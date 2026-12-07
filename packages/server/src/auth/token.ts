import type { IncomingHttpHeaders } from "node:http";

import { WS_AUTH_TOKEN_PROTOCOL_PREFIX } from "@pivia/protocol";

/**
 * Parse a `Bearer <token>` Authorization header value.
 *
 * Rejects empty tokens and tokens containing whitespace so malformed headers cannot pass partial
 * values to session lookup.
 */
export function readBearerToken(header: string | undefined): string | undefined {
    if (header === undefined) {
        return undefined;
    }
    const match = /^bearer\s+(\S+)$/i.exec(header.trim());
    return match?.[1];
}

/**
 * Extract the session token from incoming HTTP or WebSocket upgrade headers.
 *
 * Precedence is `Authorization: Bearer`, falling back to `Sec-WebSocket-Protocol`
 * (`pivia.token.<token>`) only on WebSocket upgrade requests.
 */
export function readRequestSessionToken(headers: IncomingHttpHeaders): string | undefined {
    const bearer = readBearerToken(headers.authorization);
    if (bearer !== undefined) {
        return bearer;
    }
    if (headers.upgrade?.toLowerCase() === "websocket") {
        return readWsSubprotocolToken(headers["sec-websocket-protocol"]);
    }
    return undefined;
}

/**
 * Extract a session token passed via `Sec-WebSocket-Protocol` (`pivia.token.<token>`).
 *
 * Browsers cannot attach `Authorization` headers to `new WebSocket()`, so cross-origin clients
 * pass their bearer token in the subprotocol list instead of a URL query parameter.
 */
export function readWsSubprotocolToken(header: string | string[] | undefined): string | undefined {
    if (header === undefined) {
        return undefined;
    }
    const rawValues = Array.isArray(header) ? header : [header];
    for (const raw of rawValues) {
        for (const item of raw.split(",")) {
            const protocol = item.trim();
            if (!protocol.startsWith(WS_AUTH_TOKEN_PROTOCOL_PREFIX)) {
                continue;
            }
            const token = protocol.slice(WS_AUTH_TOKEN_PROTOCOL_PREFIX.length);
            if (token.length > 0 && !/\s/.test(token)) {
                return token;
            }
        }
    }
    return undefined;
}
