import type { CatalogStreamMessage, HostId, SessionId, SessionSummary } from "@pivia/protocol";

import type { PinsByHost, WorkspaceState } from "./types";

/** Pure slice produced by applying one {@link CatalogStreamMessage}. */
type CatalogReduction = Pick<WorkspaceState, "pinsByHost" | "sessions" | "sync">;

/**
 * Apply one `catalog:snapshot`, `catalog:upsert`, or `catalog:remove` message to workspace state.
 *
 * Handles every variant of {@link CatalogStreamMessage} exhaustively without a catch-all `default`
 * branch, and prunes stale pins for the active host when a full snapshot arrives.
 */
export function reduceCatalogMessage(state: WorkspaceState, message: CatalogStreamMessage): CatalogReduction {
    switch (message.type) {
        case "catalog:remove": {
            const nextSessions = removeSessionSummary(state.sessions, message.id);
            const nextPins =
                state.hostId === null ? state.pinsByHost : removePinForHost(state.pinsByHost, state.hostId, message.id);
            return {
                pinsByHost: nextPins,
                sessions: nextSessions,
                sync: state.sync,
            };
        }
        case "catalog:snapshot": {
            const ids = new Set(message.snapshot.sessions.map((session) => session.id));
            const nextPins =
                state.hostId === null ? state.pinsByHost : prunePinsForHost(state.pinsByHost, state.hostId, ids);
            return {
                pinsByHost: nextPins,
                sessions: message.snapshot.sessions,
                sync: { kind: "live", updatedAtMs: message.snapshot.updatedAtMs },
            };
        }
        case "catalog:upsert":
            return {
                pinsByHost: state.pinsByHost,
                sessions: upsertSessionSummary(state.sessions, message.session),
                sync: state.sync,
            };
    }
}

/** Toggle a folder path in the collapsed-folders list. */
export function toggleCollapsedFolder(collapsedFolders: readonly string[], cwd: string): readonly string[] {
    return collapsedFolders.includes(cwd)
        ? collapsedFolders.filter((entry) => entry !== cwd)
        : [...collapsedFolders, cwd];
}

/** Toggle `sessionId` inside the pinned list for `hostId`, dropping empty host entries. */
export function togglePinForHost(pinsByHost: PinsByHost, hostId: HostId, sessionId: SessionId): PinsByHost {
    const existing = pinsByHost[hostId] ?? [];
    if (existing.includes(sessionId)) {
        return removePinForHost(pinsByHost, hostId, sessionId);
    }
    return {
        ...pinsByHost,
        [hostId]: [...existing, sessionId],
    };
}

function prunePinsForHost(pinsByHost: PinsByHost, hostId: HostId, validIds: ReadonlySet<SessionId>): PinsByHost {
    const existing = pinsByHost[hostId];
    if (existing === undefined) {
        return pinsByHost;
    }
    const filtered = existing.filter((id) => validIds.has(id));
    if (filtered.length === existing.length) {
        return pinsByHost;
    }
    return replaceHostPins(pinsByHost, hostId, filtered);
}

function removePinForHost(pinsByHost: PinsByHost, hostId: HostId, sessionId: SessionId): PinsByHost {
    const existing = pinsByHost[hostId];
    if (existing === undefined || !existing.includes(sessionId)) {
        return pinsByHost;
    }
    return replaceHostPins(
        pinsByHost,
        hostId,
        existing.filter((id) => id !== sessionId),
    );
}

function removeSessionSummary(sessions: readonly SessionSummary[], sessionId: SessionId): readonly SessionSummary[] {
    const next = sessions.filter((session) => session.id !== sessionId);
    return next.length === sessions.length ? sessions : next;
}

function replaceHostPins(pinsByHost: PinsByHost, hostId: HostId, nextList: readonly SessionId[]): PinsByHost {
    if (nextList.length > 0) {
        return {
            ...pinsByHost,
            [hostId]: nextList,
        };
    }
    const copy: Record<HostId, readonly SessionId[]> = { ...pinsByHost };
    delete copy[hostId];
    return copy;
}

function upsertSessionSummary(
    sessions: readonly SessionSummary[],
    nextSession: SessionSummary,
): readonly SessionSummary[] {
    const index = sessions.findIndex((session) => session.id === nextSession.id);
    return index === -1 ? [nextSession, ...sessions] : sessions.with(index, nextSession);
}
