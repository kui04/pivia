import type { StateStorage } from "zustand/middleware";

import { Logger } from "./logger";

/** Minimal browser `Storage` subset needed by {@link createSafeStateStorage}. */
export type StorageLike = Pick<Storage, "getItem" | "removeItem" | "setItem">;

/** Create an isolated in-memory `StateStorage` for unit tests and stories. */
export function createMemoryStateStorage(): StateStorage {
    const memory = new Map<string, string>();
    return {
        getItem: (name) => memory.get(name) ?? null,
        removeItem: (name) => {
            memory.delete(name);
        },
        setItem: (name, value) => {
            memory.set(name, value);
        },
    };
}

/**
 * Create a `StateStorage` backed by `localStorage`, guarded against browser storage errors.
 *
 * `window.localStorage` throws `SecurityError` when the origin may not persist data or a policy
 * blocks it, and `Storage.setItem` throws `QuotaExceededError` when the quota is exhausted. Only
 * mutations need a guard: zustand routes a failing hydration read to its error callback, but calls
 * `setItem` and `removeItem` unguarded, so a throw there would escape into store actions.
 *
 * Persistence stays best effort, so the state lives in memory and a failed mutation is logged once
 * per key instead of aborting the caller.
 */
export function createSafeStateStorage(backing?: null | StorageLike): StateStorage {
    const resolvedBacking = backing === undefined ? resolveBrowserLocalStorage() : backing;
    const warnedKeys = new Set<string>();

    const warnOnce = (operation: string, name: string, error: unknown): void => {
        if (warnedKeys.has(name)) {
            return;
        }
        warnedKeys.add(name);
        Logger.warn(`localStorage ${operation} failed for key "${name}"; persistence is best effort`, error);
    };

    return {
        getItem: (name) => resolvedBacking?.getItem(name) ?? null,

        removeItem(name) {
            try {
                resolvedBacking?.removeItem(name);
            } catch (error) {
                warnOnce("remove", name, error);
            }
        },

        setItem(name, value) {
            try {
                resolvedBacking?.setItem(name, value);
            } catch (error) {
                warnOnce("write", name, error);
            }
        },
    };
}

function resolveBrowserLocalStorage(): null | StorageLike {
    if (typeof window === "undefined") {
        return null;
    }
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}
