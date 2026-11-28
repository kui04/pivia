import type { LazyDatabase, LazyDatabaseOptions } from "@/lib/indexeddb";
import type { FetchLike } from "@/lib/transport";

import type { ProviderLogoStores } from "./schema";

/** Default TTL for a resolved SVG logo (24 hours). */
export const PROVIDER_LOGO_TTL_MS = 24 * 60 * 60 * 1000;

/** Retry cooldown after a missing logo or a failed fetch (30 minutes). */
export const PROVIDER_LOGO_RETRY_MS = 30 * 60 * 1000;

/** Public provider logo cache. */
export interface ProviderLogoCache {
    /** Removes one provider row. */
    clear(provider: string): Promise<void>;
    /** Removes every persisted provider row. */
    clearAll(): Promise<void>;
    /** Returns the memory-only entry for the first synchronous render. */
    getCached(provider: string): null | ProviderLogoState;
    /**
     * Resolves memory, then IndexedDB, then the models.dev SVG endpoint.
     *
     * The provider slug is parsed here; an invalid slug resolves to `{ kind: "missing" }`.
     */
    load(provider: string): Promise<ProviderLogoState>;
}

/** Options for {@link createProviderLogoCache}. */
export interface ProviderLogoCacheOptions {
    /** Injected asset database; defaults to a lazy `pivia.assets.v1` handle. */
    readonly database?: LazyDatabase<ProviderLogoStores> | undefined;
    /** Options for the default lazy asset database. Ignored when `database` is set. */
    readonly databaseOptions?: LazyDatabaseOptions | undefined;
    /** Injected fetch implementation; defaults to the global `fetch`. */
    readonly fetch?: FetchLike | undefined;
    /** Clock for TTL bookkeeping; defaults to `Date.now`. */
    readonly nowMs?: (() => number) | undefined;
    /** Retry cooldown for missing logos; defaults to {@link PROVIDER_LOGO_RETRY_MS}. */
    readonly retryMs?: number | undefined;
    /** TTL for resolved SVG logos; defaults to {@link PROVIDER_LOGO_TTL_MS}. */
    readonly ttlMs?: number | undefined;
}

/** Resolved logo state used by the UI. */
export type ProviderLogoState = { readonly kind: "missing" } | { readonly kind: "svg"; readonly svg: string };
