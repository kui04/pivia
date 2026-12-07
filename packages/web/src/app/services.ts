import type { NormalizedHost, PiviaClient, PiviaClientOptions } from "@/core/api";

import { createPiviaClient } from "@/core/api";
import { AppCache, type PinnedSessionKey } from "@/core/cache";

/** App-level infrastructure services shared with lifecycle-scoped feature providers inside `src/app/`. */
export interface AppServices {
    readonly bindConnection: (binding: ConnectionAuthBinding) => () => void;
    readonly bindPinnedSessions: (provider: PinnedSessionsProvider) => () => void;
    readonly cache: AppCache;
    readonly client: PiviaClient;
    readonly dispose: () => void;
}

/** Optional overrides for constructing an isolated {@link AppServices} in tests and stories. */
export interface AppServicesOptions {
    readonly cache?: AppCache | undefined;
    readonly fetchImpl?: typeof fetch | undefined;
    readonly nowMs?: (() => number) | undefined;
    readonly wsOptions?: PiviaClientOptions["wsOptions"] | undefined;
}

/** Late-bound connection auth/host callbacks supplied by `ConnectionProvider`. */
export interface ConnectionAuthBinding {
    readonly getHost: () => NormalizedHost | undefined;
    readonly getToken: () => string | undefined;
    readonly onUnauthorized: () => void;
}

/** Reader returning pinned sessions across hosts for cache eviction protection. */
export type PinnedSessionsProvider = () => readonly PinnedSessionKey[];

/**
 * Create the application's long-lived infrastructure (`PiviaClient` and `AppCache`).
 *
 * Domain providers register narrow runtime bindings (`bindConnection`, `bindPinnedSessions`) while
 * mounted so `AppServices` stays decoupled from React and individual feature store lifecycles.
 */
export function createAppServices(options: AppServicesOptions = {}): AppServices {
    let activeConnection: ConnectionAuthBinding | null = null;
    let activePinnedSessions: null | PinnedSessionsProvider = null;

    const client = createPiviaClient({
        fetchImpl: options.fetchImpl,
        getHost: () => activeConnection?.getHost(),
        getToken: () => activeConnection?.getToken(),
        onUnauthorized: () => {
            activeConnection?.onUnauthorized();
        },
        wsOptions: options.wsOptions,
    });

    const cache =
        options.cache ??
        new AppCache({
            getPinnedSessions: () => activePinnedSessions?.() ?? [],
            nowMs: options.nowMs,
        });

    return {
        bindConnection(binding) {
            activeConnection = binding;
            return () => {
                // Compare identity so React StrictMode cleanup never clears a newer mount's binding.
                if (activeConnection === binding) {
                    activeConnection = null;
                }
            };
        },

        bindPinnedSessions(provider) {
            activePinnedSessions = provider;
            return () => {
                if (activePinnedSessions === provider) {
                    activePinnedSessions = null;
                }
            };
        },

        cache,
        client,

        dispose() {
            activeConnection = null;
            activePinnedSessions = null;
            client.disconnectSocket();
        },
    };
}
