import type { HostId } from "@pivia/protocol";

import type { AppCacheOptions, CacheBudget, CacheLifecycle, CacheStatus, CatalogCache, SessionCache } from "./types";

import { DEFAULT_CACHE_BUDGET } from "./core/eviction";
import { CatalogRepository } from "./repositories/catalog";
import { SessionRepository } from "./repositories/session";
import { CacheExecutor } from "./storage/executor";
import { DEFAULT_APP_CACHE_DB_NAME } from "./storage/schema";

export type {
    AppCacheOptions,
    ApplyTranscriptResult,
    CacheBudget,
    CachedCatalogSnapshot,
    CacheDisableReason,
    CachedSessionEntry,
    CachedSessionSnapshot,
    CacheLifecycle,
    CacheReadResult,
    CacheStatus,
    CatalogCache,
    InlineSessionTranscript,
    PinnedSessionKey,
    SessionCache,
    SessionResumeCursor,
} from "./types";

/** Root client cache facade composed of narrow domain repositories and lifecycle controls. */
export class AppCache implements CacheLifecycle {
    readonly catalog: CatalogCache;
    readonly sessions: SessionCache;
    readonly #executor: CacheExecutor;

    constructor(options: AppCacheOptions = {}) {
        const nowMs = options.nowMs ?? (() => Date.now());
        const budget: CacheBudget = {
            maxSessions: options.budget?.maxSessions ?? DEFAULT_CACHE_BUDGET.maxSessions,
            maxTotalBytes: options.budget?.maxTotalBytes ?? DEFAULT_CACHE_BUDGET.maxTotalBytes,
        };
        this.#executor = new CacheExecutor({
            budget,
            dbName: options.dbName ?? DEFAULT_APP_CACHE_DB_NAME,
            getPinnedSessions: options.getPinnedSessions,
        });
        this.catalog = new CatalogRepository(this.#executor, nowMs);
        this.sessions = new SessionRepository(this.#executor, {
            nowMs,
        });
    }

    clearAll(): Promise<void> {
        return this.#executor.clearAll();
    }

    clearHost(hostId: HostId): Promise<void> {
        return this.#executor.clearHost(hostId);
    }

    status(): CacheStatus {
        return this.#executor.status();
    }
}
