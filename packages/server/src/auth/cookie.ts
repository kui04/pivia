/** Session cookie name shared by the server routes and the web client. */
export const SESSION_COOKIE_NAME = "pivia_session";

/** Attributes that issue a session cookie. */
export interface SessionCookieAttributes {
    /** Token lifetime; written as `Max-Age` in whole seconds. */
    readonly maxAgeMs: number;
    /** True behind TLS; a `Secure` cookie never leaves the origin over plain HTTP. */
    readonly secure: boolean;
}

/**
 * Read the session token from a raw `Cookie` header.
 *
 * The gate runs on `onRequest`, before any cookie plugin could parse the header, so the token is
 * read here from the raw value. The first matching name wins; a missing or empty value yields
 * `undefined`, which the service treats as unauthenticated.
 */
export function readSessionToken(cookieHeader: string | undefined): string | undefined {
    if (cookieHeader === undefined) {
        return undefined;
    }
    for (const part of cookieHeader.split(";")) {
        const separator = part.indexOf("=");
        if (separator === -1 || part.slice(0, separator).trim() !== SESSION_COOKIE_NAME) {
            continue;
        }
        const value = part.slice(separator + 1).trim();
        return value === "" ? undefined : value;
    }
    return undefined;
}

/** Build the `Set-Cookie` value that removes the session cookie. */
export function serializeClearedSessionCookie(secure: boolean): string {
    return `${SESSION_COOKIE_NAME}=; Max-Age=0; ${sharedAttributes(secure)}`;
}

/** Build the `Set-Cookie` value that issues a session. */
export function serializeSessionCookie(token: string, attributes: SessionCookieAttributes): string {
    const maxAgeSeconds = Math.floor(attributes.maxAgeMs / 1000);
    return `${SESSION_COOKIE_NAME}=${token}; Max-Age=${maxAgeSeconds}; ${sharedAttributes(attributes.secure)}`;
}

/**
 * Attributes shared by the issuing and the clearing header.
 *
 * `SameSite=Strict` keeps the cookie off cross-site requests, which stops another origin from
 * riding a session. It is not a complete CSRF defence, because every port on `localhost` counts as
 * the same site, so a state-changing route still needs an origin check before this app is exposed.
 */
function sharedAttributes(secure: boolean): string {
    return `Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}
