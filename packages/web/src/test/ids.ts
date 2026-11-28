import { type EntriesVersion, parseEntriesVersion, parseSessionId, type SessionId } from "@pivia/protocol";

/** Parses an entries version literal; an invalid literal is a test bug. */
export function ev(raw: string): EntriesVersion {
    const parsed = parseEntriesVersion(raw);
    if (parsed === null) {
        throw new Error(`Invalid test entries version: ${raw}`);
    }
    return parsed;
}

/** Parses a session id literal; an invalid literal is a test bug. */
export function sid(raw: string): SessionId {
    const parsed = parseSessionId(raw);
    if (parsed === null) {
        throw new Error(`Invalid test session id: ${raw}`);
    }
    return parsed;
}
