import type { FSWatcher } from "chokidar";

import { watch } from "chokidar";

import type { Logger } from "../logger.ts";

/** Default window that coalesces a burst of filesystem events. */
export const DEFAULT_WATCH_THROTTLE_MS = 1000;

/** Options for {@link FileWatcher}. */
export interface FileWatcherOptions {
    readonly logger: Logger;
    /** Window that coalesces a burst; defaults to {@link DEFAULT_WATCH_THROTTLE_MS}. */
    readonly throttleMs?: number | undefined;
}

/** Receives one coalesced batch of changed absolute paths. */
export type WatchListener = (paths: readonly string[]) => void;

interface WatchedPath {
    readonly listeners: Set<WatchListener>;
    readonly pending: Set<string>;
    timer: NodeJS.Timeout | undefined;
    readonly watcher: FSWatcher;
}

/**
 * Shared file and directory watcher.
 *
 * One chokidar instance exists per watched path, so several consumers share one native watch and
 * one coalescing window instead of duplicating them: the session catalog subscribes today, and the
 * session runtime or the settings reader can subscribe later without a second scanner over the
 * same tree. Every listener of a path receives the same batch.
 *
 * A missing target is not an error. chokidar watches the nearest existing ancestor and reports the
 * path once it appears, so a session root created after startup is picked up.
 */
export class FileWatcher {
    #closed = false;
    readonly #logger: Logger;
    readonly #paths = new Map<string, WatchedPath>();
    readonly #throttleMs: number;

    constructor(options: FileWatcherOptions) {
        this.#logger = options.logger;
        this.#throttleMs = options.throttleMs ?? DEFAULT_WATCH_THROTTLE_MS;
    }

    /** Stop every watcher and drop every subscription. Safe to call twice. */
    async close(): Promise<void> {
        this.#closed = true;
        const entries = [...this.#paths.values()];
        this.#paths.clear();
        for (const entry of entries) {
            if (entry.timer !== undefined) {
                clearTimeout(entry.timer);
                entry.timer = undefined;
            }
            entry.pending.clear();
            entry.listeners.clear();
        }
        await Promise.all(entries.map((entry) => entry.watcher.close()));
    }

    /**
     * Subscribe to changes under `path`.
     *
     * Returns an unsubscribe function; the chokidar instance closes when its last subscriber
     * leaves. A listener always receives a non-empty batch of changed paths, at most one batch per
     * throttle window, with a trailing batch for changes that arrived inside the window.
     *
     * @throws Error when this watcher was already closed.
     */
    watch(path: string, listener: WatchListener): () => void {
        if (this.#closed) {
            throw new Error("FileWatcher is closed.");
        }
        const existing = this.#paths.get(path);
        if (existing !== undefined) {
            existing.listeners.add(listener);
            return () => {
                this.#unsubscribe(path, existing, listener);
            };
        }

        const entry: WatchedPath = {
            listeners: new Set([listener]),
            pending: new Set(),
            timer: undefined,
            watcher: watch(path, { ignoreInitial: true }),
        };
        entry.watcher.on("all", (_event, changedPath) => {
            this.#collect(entry, changedPath);
        });
        entry.watcher.on("error", (error) => {
            this.#logger.warn({ err: error, path }, "file watcher error");
        });
        this.#logger.debug({ path }, "watching path");
        this.#paths.set(path, entry);
        return () => {
            this.#unsubscribe(path, entry, listener);
        };
    }

    #collect(entry: WatchedPath, changedPath: string): void {
        if (this.#closed) {
            return;
        }
        entry.pending.add(changedPath);
        if (entry.timer !== undefined) {
            return;
        }
        this.#flush(entry);
        this.#startWindow(entry);
    }

    #flush(entry: WatchedPath): void {
        if (entry.pending.size === 0) {
            return;
        }
        const paths = [...entry.pending];
        entry.pending.clear();
        for (const listener of entry.listeners) {
            try {
                listener(paths);
            } catch (error) {
                this.#logger.warn({ err: error }, "file watcher listener failed");
            }
        }
    }

    #startWindow(entry: WatchedPath): void {
        const timer = setTimeout(() => {
            entry.timer = undefined;
            if (this.#closed || entry.pending.size === 0) {
                return;
            }
            this.#flush(entry);
            this.#startWindow(entry);
        }, this.#throttleMs);
        // A pending batch must not keep the process alive on its own.
        timer.unref();
        entry.timer = timer;
    }

    #unsubscribe(path: string, entry: WatchedPath, listener: WatchListener): void {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) {
            return;
        }
        if (entry.timer !== undefined) {
            clearTimeout(entry.timer);
            entry.timer = undefined;
        }
        this.#paths.delete(path);
        this.#logger.debug({ path }, "stopped watching path");
        void entry.watcher.close();
    }
}
