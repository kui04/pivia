import type { SessionId, SessionRuntimeState, SessionSummary } from "@pivia/protocol";

/** Display badge state for an active session runtime. */
export type ActiveSessionBadge = "attached" | "closing" | "compacting" | "starting" | "streaming";

/** Trailing status slot of a {@link SessionRowView}: idle relative age or active status dot. */
export type SessionRowStatus =
    { readonly kind: "active"; readonly label: string; readonly state: ActiveSessionBadge } | { readonly kind: "idle" };

/** One session row projected for the workspace sidebar. */
export interface SessionRowView {
    readonly attachedClients: number;
    readonly createdAtMs: number;
    readonly cwd: string;
    readonly id: SessionId;
    readonly named: boolean;
    readonly pinned: boolean;
    readonly runtimeState: SessionRuntimeState;
    readonly selected: boolean;
    readonly title: string;
}

/** Resolved display title and whether the session has an explicit user name. */
export interface SessionTitle {
    readonly named: boolean;
    readonly title: string;
}

/** One working directory and its unpinned sessions. */
export interface SidebarFolderSection {
    readonly collapsed: boolean;
    readonly cwd: string;
    readonly label: string;
    readonly sessions: readonly SessionRowView[];
}

/** Everything the session sidebar renders. */
export interface SidebarModel {
    /** Unpinned sessions grouped by working directory, newest created group first. */
    readonly folders: readonly SidebarFolderSection[];
    /** Number of sessions matching the active search query. */
    readonly matched: number;
    /** Pinned sessions, newest created first. */
    readonly pinned: readonly SessionRowView[];
    /** Total number of sessions in the catalog. */
    readonly total: number;
}

/** Inputs required to derive a {@link SidebarModel}. */
export interface SidebarModelInput {
    readonly collapsedFolders: readonly string[];
    readonly pins: readonly SessionId[];
    readonly query: string;
    readonly selectedId: null | SessionId;
    readonly sessions: readonly SessionSummary[];
}

const UNTITLED_SESSION = "Untitled session";

/**
 * Project pinned rows and directory sections for the workspace sidebar.
 *
 * A query filters against name, first message, and working directory, expanding all matching
 * folders so search hits are never hidden inside a collapsed group.
 */
export function buildSidebarModel(input: SidebarModelInput): SidebarModel {
    const { collapsedFolders, pins, query, selectedId, sessions } = input;
    const needle = query.trim().toLowerCase();
    const pinnedIds = new Set(pins);

    const pinned: SessionRowView[] = [];
    const grouped = new Map<string, SessionRowView[]>();
    let matched = 0;

    for (const summary of sessions) {
        if (needle !== "" && !matchesSearch(summary, needle)) {
            continue;
        }
        matched += 1;
        const row = toRow(summary, pinnedIds, selectedId);
        if (row.pinned) {
            pinned.push(row);
            continue;
        }
        const existing = grouped.get(row.cwd);
        if (existing === undefined) {
            grouped.set(row.cwd, [row]);
        } else {
            existing.push(row);
        }
    }

    pinned.sort(compareSessions);

    const folders: SidebarFolderSection[] = [];
    for (const [cwd, rows] of grouped) {
        rows.sort(compareSessions);
        folders.push({
            collapsed: needle === "" && collapsedFolders.includes(cwd),
            cwd,
            label: folderLabel(cwd),
            sessions: rows,
        });
    }

    folders.sort((a, b) => {
        const newestA = a.sessions[0]?.createdAtMs ?? 0;
        const newestB = b.sessions[0]?.createdAtMs ?? 0;
        if (newestA !== newestB) {
            return newestB - newestA;
        }
        return a.cwd < b.cwd ? -1 : a.cwd > b.cwd ? 1 : 0;
    });

    return {
        folders,
        matched,
        pinned,
        total: sessions.length,
    };
}

/** Collect unique non-empty working directories ordered from the newest created session first. */
export function collectKnownCwds(sessions: readonly SessionSummary[]): readonly string[] {
    const ordered = [...sessions].sort(compareSessions);
    const seen = new Set<string>();
    const cwds: string[] = [];

    for (const summary of ordered) {
        const cwd = summary.cwd.trim();
        if (cwd === "" || seen.has(cwd)) {
            continue;
        }
        seen.add(cwd);
        cwds.push(cwd);
    }

    return cwds;
}

/** Order sessions by creation time descending, with session ID as a deterministic tiebreak. */
export function compareSessions(
    a: Pick<SessionSummary, "createdAtMs" | "id">,
    b: Pick<SessionSummary, "createdAtMs" | "id">,
): number {
    if (a.createdAtMs !== b.createdAtMs) {
        return b.createdAtMs - a.createdAtMs;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Derive a compact folder title from `cwd` (the trailing path segment, or the root separator).
 */
export function folderLabel(cwd: string): string {
    const withoutTrailing = cwd.replace(/[\\/]+$/u, "");
    if (withoutTrailing === "") {
        return cwd === "" ? "Unknown directory" : cwd;
    }
    const separator = Math.max(withoutTrailing.lastIndexOf("/"), withoutTrailing.lastIndexOf("\\"));
    return separator === -1 ? withoutTrailing : withoutTrailing.slice(separator + 1);
}

/** Map a row's runtime state and attachment count to its trailing status representation. */
export function sessionRowStatus(row: Pick<SessionRowView, "attachedClients" | "runtimeState">): SessionRowStatus {
    switch (row.runtimeState) {
        case "closing":
            return { kind: "active", label: "Closing", state: "closing" };
        case "compacting":
            return { kind: "active", label: "Compacting", state: "compacting" };
        case "idle":
            return row.attachedClients > 0
                ? { kind: "active", label: "Attached", state: "attached" }
                : { kind: "idle" };
        case "starting":
            return { kind: "active", label: "Starting", state: "starting" };
        case "streaming":
            return { kind: "active", label: "Streaming", state: "streaming" };
    }
}

/** Resolve a session's display title: explicit name, else first message, else placeholder. */
export function sessionTitle(summary: SessionSummary): SessionTitle {
    const name = summary.name?.trim() ?? "";
    if (name !== "") {
        return { named: true, title: name };
    }
    const firstMessage = summary.firstMessage.trim();
    if (firstMessage !== "") {
        return { named: false, title: firstMessage };
    }
    return { named: false, title: UNTITLED_SESSION };
}

function matchesSearch(summary: SessionSummary, needle: string): boolean {
    return (
        (summary.name?.toLowerCase().includes(needle) ?? false) ||
        summary.firstMessage.toLowerCase().includes(needle) ||
        summary.cwd.toLowerCase().includes(needle)
    );
}

function toRow(summary: SessionSummary, pins: ReadonlySet<SessionId>, selectedId: null | SessionId): SessionRowView {
    const { named, title } = sessionTitle(summary);
    return {
        attachedClients: summary.attachedClients,
        createdAtMs: summary.createdAtMs,
        cwd: summary.cwd,
        id: summary.id,
        named,
        pinned: pins.has(summary.id),
        runtimeState: summary.runtimeState,
        selected: summary.id === selectedId,
        title,
    };
}
