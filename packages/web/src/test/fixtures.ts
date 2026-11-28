import type { FileEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import type { CatalogSnapshot, SessionSummary } from "@pivia/protocol";

import { sid } from "./ids";

/** Builds a catalog snapshot; pass overrides for the fields a test asserts. */
export function makeCatalogSnapshot(overrides: Partial<CatalogSnapshot> = {}): CatalogSnapshot {
    return { sessions: [], updatedAtMs: 1_000, ...overrides };
}

/** Builds a session header entry; pass overrides for the fields a test asserts. */
export function makeSessionHeader(overrides: Partial<SessionHeader> = {}): SessionHeader {
    return {
        cwd: "/home/u/project",
        id: "session-1",
        timestamp: "2026-04-01T00:00:00.000Z",
        type: "session",
        version: 3,
        ...overrides,
    };
}

/** Builds a catalog row; pass overrides for the fields a test asserts or sorts by. */
export function makeSessionSummary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 1_000,
        cwd: "/home/u/project",
        firstMessage: "First prompt",
        hasParent: false,
        id: sid(id),
        messageCount: 1,
        modifiedAtMs: 1_000,
        name: null,
        runtimeState: "idle",
        ...overrides,
    };
}

/** Builds a user message entry. The timestamp is milliseconds on the test's own clock. */
export function makeUserEntry(id: string, parentId: null | string, text: string, timestamp = 1): FileEntry {
    return {
        id,
        message: { content: text, role: "user", timestamp },
        parentId,
        timestamp: new Date(timestamp).toISOString(),
        type: "message",
    };
}
