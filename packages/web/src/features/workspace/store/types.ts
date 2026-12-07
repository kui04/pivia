import type { CatalogStreamMessage, HostId, SessionId, SessionSummary } from "@pivia/protocol";
import type { StateStorage } from "zustand/middleware";

import type { CatalogCache } from "@/core/cache";

/**
 * Synchronization phase of the active host's session catalog.
 *
 * Grouping `updatedAtMs` onto `cached` and `live` makes a timestamp without loaded data
 * unrepresentable at compile time.
 */
export type CatalogSyncStatus =
    | { readonly kind: "cached"; readonly updatedAtMs: number }
    | { readonly kind: "idle" }
    | { readonly kind: "live"; readonly updatedAtMs: number };

/** Persisted workspace preferences stored in `localStorage`, scoped per host. */
export interface PersistedWorkspace {
    readonly pinsByHost: PinsByHost;
}

/** Pinned session identifiers grouped by server `HostId`. */
export type PinsByHost = Readonly<Record<HostId, readonly SessionId[]>>;

/** Imperative actions exposed by the workspace store. */
export interface WorkspaceActions {
    /** Bind the store to `hostId` and hydrate stale catalog rows from IndexedDB if available. */
    readonly activateHost: (hostId: HostId) => Promise<void>;
    /** Apply one live `catalog:*` stream message and persist it to the catalog cache. */
    readonly applyStreamMessage: (message: CatalogStreamMessage) => void;
    /** Clear connection-scoped catalog state while preserving persisted `pinsByHost`. */
    readonly resetConnectionState: () => void;
    readonly setQuery: (query: string) => void;
    readonly toggleFolder: (cwd: string) => void;
    readonly togglePin: (hostId: HostId, sessionId: SessionId) => void;
}

/** Reactive state owned by the workspace store. */
export interface WorkspaceState {
    readonly collapsedFolders: readonly string[];
    readonly hostId: HostId | null;
    readonly pinsByHost: PinsByHost;
    readonly query: string;
    readonly sessions: readonly SessionSummary[];
    readonly sync: CatalogSyncStatus;
}

/** Dependencies for {@link createWorkspaceStore}. */
export interface WorkspaceStoreOptions {
    /** Narrow IndexedDB catalog repository; when omitted, catalog caching is disabled. */
    readonly cache?: CatalogCache | undefined;
    /** Custom storage backend for `pinsByHost`; defaults to safe `localStorage`. */
    readonly storage?: StateStorage | undefined;
    /** Persistence key; defaults to `pivia.workspace.v1`. */
    readonly storageKey?: string | undefined;
}
