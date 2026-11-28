import type { FileEntry } from "@earendil-works/pi-coding-agent";

import {
    isFiniteNumber,
    isNonNegativeSafeInteger,
    isRecord,
    parseEntriesVersion,
    parseSessionId,
    type SessionId,
} from "@pivia/protocol";

import type { ObjectStoreDefinition, StoreRecord } from "@/lib/indexeddb";

import type { SessionCacheMeta, SessionEntryRow } from "./types";

/** Object stores owned by the session cache. */
export type SessionStores = {
    readonly session_entries: StoreRecord<SessionEntryRow, [SessionId, number]>;
    readonly session_meta: StoreRecord<SessionCacheMeta, SessionId>;
};

/** Store names used by the session cache. */
export const SESSION_STORE = {
    sessionEntries: "session_entries",
    sessionMeta: "session_meta",
} as const satisfies Record<string, keyof SessionStores>;

/** Runtime store definitions merged into the app cache schema. */
export const SESSION_STORE_DEFINITIONS = {
    [SESSION_STORE.sessionEntries]: { keyPath: ["sessionId", "index"] },
    [SESSION_STORE.sessionMeta]: { keyPath: "sessionId" },
} as const satisfies { [K in keyof SessionStores]: ObjectStoreDefinition };

/**
 * Parses one untrusted `session_meta` row.
 *
 * Returns `null` when a field is missing, has the wrong type, or breaks an invariant the cache
 * relies on (`entryCount >= 1`, non-empty `lastEntryId`, non-negative byte count).
 */
export function parseSessionCacheMeta(raw: unknown): null | SessionCacheMeta {
    if (!isRecord(raw)) {
        return null;
    }
    const sessionId = parseSessionId(raw.sessionId);
    const entriesVersion = parseEntriesVersion(raw.entriesVersion);
    if (
        sessionId === null ||
        entriesVersion === null ||
        !isNonNegativeSafeInteger(raw.entryCount) ||
        raw.entryCount < 1 ||
        typeof raw.lastEntryId !== "string" ||
        raw.lastEntryId.length === 0 ||
        !isFiniteNumber(raw.estimatedBytes) ||
        raw.estimatedBytes < 0 ||
        !isFiniteNumber(raw.lastAccessedAtMs)
    ) {
        return null;
    }
    if (raw.entryCount === 1 && raw.lastEntryId !== sessionId) {
        return null;
    }
    return {
        entriesVersion,
        entryCount: raw.entryCount,
        estimatedBytes: raw.estimatedBytes,
        lastAccessedAtMs: raw.lastAccessedAtMs,
        lastEntryId: raw.lastEntryId,
        sessionId,
    };
}

/** Parses one untrusted `session_entries` row. */
export function parseSessionEntryRow(raw: unknown, expectedSessionId: SessionId): null | SessionEntryRow {
    if (!isRecord(raw)) {
        return null;
    }
    const sessionId = parseSessionId(raw.sessionId);
    if (sessionId !== expectedSessionId || !isNonNegativeSafeInteger(raw.index) || !isCachedFileEntry(raw.entry)) {
        return null;
    }
    return { entry: raw.entry, index: raw.index, sessionId };
}

/** Parses a contiguous `session_entries` range that must start at index 0. */
export function parseSessionEntryRows(raw: unknown, expectedSessionId: SessionId): null | SessionEntryRow[] {
    if (!Array.isArray(raw)) {
        return null;
    }
    const rows: SessionEntryRow[] = [];
    for (let index = 0; index < raw.length; index += 1) {
        const row = parseSessionEntryRow(raw[index], expectedSessionId);
        if (row === null || row.index !== index) {
            return null;
        }
        rows.push(row);
    }
    return rows;
}

/**
 * Requires every discriminant-specific field the SDK union declares.
 *
 * The protocol parser only checks `type` so pre-migration entries stay readable. Cached sessions
 * always carry a version, so the cache can reject incomplete variants instead of handing the UI
 * an entry whose `message`, `usage` or `summary` is missing.
 */
function isCachedFileEntry(raw: unknown): raw is FileEntry {
    if (!isRecord(raw) || typeof raw.type !== "string" || typeof raw.id !== "string" || raw.id.length === 0) {
        return false;
    }
    if (typeof raw.timestamp !== "string") {
        return false;
    }
    if (raw.type !== "session" && raw.parentId !== null && typeof raw.parentId !== "string") {
        return false;
    }
    switch (raw.type) {
        case "branch_summary":
            return typeof raw.fromId === "string" && typeof raw.summary === "string";
        case "compaction":
            return (
                typeof raw.summary === "string" &&
                typeof raw.firstKeptEntryId === "string" &&
                isFiniteNumber(raw.tokensBefore)
            );
        case "context_edit":
            return typeof raw.targetId === "string" && (raw.replacement === null || isRecord(raw.replacement));
        case "custom":
            return typeof raw.customType === "string";
        case "custom_message":
            return (
                typeof raw.customType === "string" &&
                (typeof raw.content === "string" || Array.isArray(raw.content)) &&
                typeof raw.display === "boolean"
            );
        case "label":
            return typeof raw.targetId === "string" && (raw.label === undefined || typeof raw.label === "string");
        case "message":
            return isRecord(raw.message);
        case "model_change":
            return typeof raw.provider === "string" && typeof raw.modelId === "string";
        case "session":
            return typeof raw.cwd === "string" && isOptionalNumber(raw.version) && isOptionalString(raw.parentSession);
        case "session_info":
            return raw.name === undefined || typeof raw.name === "string";
        case "thinking_level_change":
            return typeof raw.thinkingLevel === "string";
        case "usage":
            return (
                typeof raw.kind === "string" &&
                typeof raw.provider === "string" &&
                typeof raw.model === "string" &&
                isRecord(raw.usage)
            );
        default:
            return false;
    }
}

function isOptionalNumber(value: unknown): boolean {
    return value === undefined || isFiniteNumber(value);
}

function isOptionalString(value: unknown): boolean {
    return value === undefined || typeof value === "string";
}
