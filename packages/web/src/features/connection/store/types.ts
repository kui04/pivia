import type { HostId } from "@pivia/protocol";
import type { StateStorage } from "zustand/middleware";

import type { NormalizedHost, PiviaClient, WsConnectionStatus } from "@/core/api";

/** Imperative actions exposed by the connection store. */
export interface ConnectionActions {
    readonly clearError: () => void;
    readonly connectToHost: (rawAddress: string, password?: string) => Promise<void>;
    readonly disconnect: () => void;
    readonly markUnauthorized: () => void;
    readonly reconnectSocket: () => void;
    readonly removeRecentHost: (httpBaseUrl: string) => void;
    readonly restoreLastHost: () => Promise<void>;
    readonly signOut: () => Promise<void>;
    readonly syncSocketStatus: (status: WsConnectionStatus) => void;
}

/** Authentication mode held once connected to a host. */
export type ConnectionAuth = { readonly kind: "none" } | { readonly kind: "token"; readonly token: string };

/** Narrow API surface consumed by {@link createConnectionStore}. */
export type ConnectionClient = Pick<
    PiviaClient,
    "authStatus" | "connectSocket" | "disconnectSocket" | "health" | "login" | "logout"
>;

/** User-facing failure attached to the `idle` phase. */
export interface ConnectionFailure {
    readonly field: ConnectionFailureField;
    readonly message: string;
    readonly retryAfterSeconds?: number | undefined;
}

/** Form field associated with a {@link ConnectionFailure}. */
export type ConnectionFailureField = "host" | "password";

/** Lifecycle phase name derived from {@link ConnectionStatus}. */
export type ConnectionPhase = ConnectionStatus["phase"];

/** Reactive state owned by the connection store. */
export interface ConnectionState {
    readonly lastHostUrl: null | string;
    readonly recentHosts: readonly SavedHost[];
    readonly status: ConnectionStatus;
}

/**
 * Discriminated union representing every legal host connection and authentication state.
 *
 * Grouping phase-specific fields on each variant makes illegal combinations (such as `connected`
 * without a host, or `retryAfterSeconds` without a failure) unrepresentable at compile time.
 */
export type ConnectionStatus =
    | {
          readonly auth: ConnectionAuth;
          readonly host: NormalizedHost;
          readonly hostId: HostId;
          readonly phase: "connected";
          readonly serverVersion: string;
          readonly socketStatus: WsConnectionStatus;
      }
    | {
          readonly failure?: ConnectionFailure | undefined;
          readonly phase: "idle";
          readonly prefillHost?: string | undefined;
      }
    | {
          readonly host: NormalizedHost;
          readonly phase: "connecting";
      };

/** Dependencies for {@link createConnectionStore}. */
export interface ConnectionStoreOptions {
    readonly client: ConnectionClient;
    /** Clock override for deterministic tests; defaults to `Date.now`. */
    readonly nowMs?: (() => number) | undefined;
    /** Custom storage backend; defaults to safe `localStorage`. */
    readonly storage?: StateStorage | undefined;
    /** Persistence key; defaults to `pivia.connection.v1`. */
    readonly storageKey?: string | undefined;
}

/** Persisted entry for a previously contacted Pivia server. */
export interface SavedHost {
    readonly httpBaseUrl: string;
    readonly lastConnectedAtMs: number;
    readonly token?: string | undefined;
}
