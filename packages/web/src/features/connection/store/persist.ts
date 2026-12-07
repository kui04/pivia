import { Type } from "typebox";
import { Value } from "typebox/value";

import { parseHostAddress } from "@/core/api";

import type { SavedHost } from "./types";

const MAX_RECENT_HOSTS_CAP = 12;

/** Maximum number of recent host entries retained in persisted storage. */
export const MAX_RECENT_HOSTS = MAX_RECENT_HOSTS_CAP;

/**
 * Bearer token read back from storage.
 *
 * The server issues base64url tokens, and the client sends its token as a `Sec-WebSocket-Protocol`
 * value, which must stay a header token (RFC 9110, section 5.6.2). Only that alphabet is accepted, so
 * a stored value with a separator is dropped instead of breaking the socket handshake.
 */
const TokenSchema = Type.String({ pattern: "^[A-Za-z0-9_-]+$" });

/** Last connection time; a value that is not a finite, non-negative number is unusable. */
const LastConnectedAtMsSchema = Type.Number({ minimum: 0 });

/** Candidate host URL before {@link parseHostAddress} normalizes it. */
const HostUrlSchema = Type.String({ minLength: 1 });

/**
 * Stored fields of one recent host.
 *
 * `lastConnectedAtMs` and `token` carry no constraint here, because an unusable value is repaired on
 * its own instead of dropping the host and with it the URL from the history. Unknown fields are
 * ignored, so one client version reads the record another version wrote.
 */
const SavedHostRecordSchema = Type.Object({
    httpBaseUrl: Type.String(),
    lastConnectedAtMs: Type.Optional(Type.Unknown()),
    token: Type.Optional(Type.Unknown()),
});

/**
 * Stored connection slice.
 *
 * Only the object shape is checked here; each field is validated on its own so one corrupt field
 * cannot discard the other.
 */
const PersistedConnectionRecordSchema = Type.Object(
    {
        lastHostUrl: Type.Optional(Type.Unknown()),
        recentHosts: Type.Optional(Type.Unknown()),
    },
    { additionalProperties: true },
);

/** Stored history list; one entry is validated at a time. */
const RecentHostsSchema = Type.Array(Type.Unknown());

export interface PersistedConnectionSlice {
    readonly lastHostUrl: null | string;
    readonly recentHosts: readonly SavedHost[];
}

/** Remove the saved bearer token for `httpBaseUrl` while keeping the host in history. */
export function clearHostToken(hosts: readonly SavedHost[], httpBaseUrl: string): readonly SavedHost[] {
    if (!hosts.some((host) => host.httpBaseUrl === httpBaseUrl && host.token !== undefined)) {
        return hosts;
    }
    return hosts.map((host) => {
        if (host.httpBaseUrl !== httpBaseUrl || host.token === undefined) {
            return host;
        }
        return {
            httpBaseUrl: host.httpBaseUrl,
            lastConnectedAtMs: host.lastConnectedAtMs,
        };
    });
}

/** Return the stored bearer token for `httpBaseUrl`, if any. */
export function findSavedToken(hosts: readonly SavedHost[], httpBaseUrl: string): string | undefined {
    return hosts.find((host) => host.httpBaseUrl === httpBaseUrl)?.token;
}

/**
 * Validate and normalize untrusted data loaded from `localStorage`.
 *
 * Invalid or malformed entries are dropped silently so corrupt storage never breaks startup.
 */
export function parsePersistedConnection(raw: unknown): PersistedConnectionSlice {
    if (!Value.Check(PersistedConnectionRecordSchema, raw)) {
        return { lastHostUrl: null, recentHosts: [] };
    }

    return {
        lastHostUrl: parseStoredHostUrl(raw.lastHostUrl),
        recentHosts: parseStoredHosts(raw.recentHosts),
    };
}

/** Remove `httpBaseUrl` from the recent host list, returning the same array on a no-op. */
export function removeHostEntry(hosts: readonly SavedHost[], httpBaseUrl: string): readonly SavedHost[] {
    const next = hosts.filter((host) => host.httpBaseUrl !== httpBaseUrl);
    return next.length === hosts.length ? hosts : next;
}

/** Insert or update `entry` at the front of `hosts`, deduplicated and capped at {@link MAX_RECENT_HOSTS}. */
export function upsertRecentHost(hosts: readonly SavedHost[], entry: SavedHost): readonly SavedHost[] {
    const filtered = hosts.filter((host) => host.httpBaseUrl !== entry.httpBaseUrl);
    const next = [entry, ...filtered];
    next.sort((a, b) => b.lastConnectedAtMs - a.lastConnectedAtMs);
    return next.slice(0, MAX_RECENT_HOSTS);
}

function parseSavedHost(raw: unknown): SavedHost | undefined {
    if (!Value.Check(SavedHostRecordSchema, raw)) {
        return undefined;
    }
    const httpBaseUrl = parseStoredHostUrl(raw.httpBaseUrl);
    if (httpBaseUrl === null) {
        return undefined;
    }

    const lastConnectedAtMs = Value.Check(LastConnectedAtMsSchema, raw.lastConnectedAtMs) ? raw.lastConnectedAtMs : 0;
    const token = Value.Check(TokenSchema, raw.token) ? raw.token : undefined;

    return {
        httpBaseUrl,
        lastConnectedAtMs,
        ...(token === undefined ? {} : { token }),
    };
}

function parseStoredHosts(raw: unknown): readonly SavedHost[] {
    if (!Value.Check(RecentHostsSchema, raw)) {
        return [];
    }
    const byUrl = new Map<string, SavedHost>();
    for (const item of raw) {
        const parsed = parseSavedHost(item);
        if (parsed === undefined) {
            continue;
        }
        const existing = byUrl.get(parsed.httpBaseUrl);
        if (existing === undefined || parsed.lastConnectedAtMs > existing.lastConnectedAtMs) {
            byUrl.set(parsed.httpBaseUrl, parsed);
        }
    }
    return [...byUrl.values()].sort((a, b) => b.lastConnectedAtMs - a.lastConnectedAtMs).slice(0, MAX_RECENT_HOSTS);
}

function parseStoredHostUrl(raw: unknown): null | string {
    if (!Value.Check(HostUrlSchema, raw)) {
        return null;
    }
    const parsed = parseHostAddress(raw);
    return parsed.ok ? parsed.host.httpBaseUrl : null;
}
