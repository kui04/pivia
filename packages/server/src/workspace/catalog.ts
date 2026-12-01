import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import type { CatalogMessage, CatalogSnapshot, SessionId, SessionSummary } from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import type { FileWatcher } from "../fs/watcher.ts";
import type { Logger } from "../logger.ts";

import { type SessionRuntimeFacts, toSessionSummary } from "./wire/index.ts";

/** One message the catalog itself produces; a heartbeat belongs to the transport, not to the catalog. */
export type CatalogEvent = Exclude<CatalogMessage, { type: "heartbeat" }>;

/** Options for {@link SessionCatalog}. */
export interface SessionCatalogOptions {
    /** Directory passed to `SessionManager.listAll`; `undefined` keeps the SDK default root. */
    readonly listDir?: string | undefined;
    readonly logger: Logger;
    /** Clock for `updatedAtMs`; defaults to `Date.now`. */
    readonly nowMs?: (() => number) | undefined;
    /**
     * Shared watcher and the directory it must observe.
     *
     * Without it the catalog stays current only up to its last attach; with it, every filesystem
     * burst triggers a rescan.
     */
    readonly watch?: { readonly dir: string; readonly watcher: FileWatcher } | undefined;
}

interface Attachment {
    readonly listener: (message: CatalogEvent) => void;
    ready: boolean;
}

/**
 * Catalog of every session file the Pi SDK can discover.
 *
 * The catalog holds no session state of its own: every scan asks `SessionManager.listAll` again and
 * projects the rows, so the list always describes the disk. That is the only reading path the SDK
 * offers, and it keeps the server free of a second session parser that could drift from Pi's.
 *
 * A scan is single-flight. Attaching a client registers it first and scans afterwards, so a change
 * that lands during the scan is delivered after that client's snapshot rather than before it, and
 * a client never sees a live message for a state it has not received yet.
 */
export class SessionCatalog {
    readonly #attachments = new Set<Attachment>();
    readonly #detachWatch: (() => void) | undefined;
    #disposed = false;
    readonly #facts = new Map<string, SessionRuntimeFacts>();
    readonly #listDir: string | undefined;
    #locations = new Map<string, string>();
    readonly #logger: Logger;
    readonly #nowMs: () => number;
    #pending: null | Promise<void> = null;
    #rows = new Map<string, SessionSummary>();
    #scanned = false;

    constructor(options: SessionCatalogOptions) {
        this.#listDir = options.listDir;
        this.#logger = options.logger;
        this.#nowMs = options.nowMs ?? Date.now;
        const watchOptions = options.watch;
        this.#detachWatch =
            watchOptions === undefined
                ? undefined
                : watchOptions.watcher.watch(watchOptions.dir, () => {
                      void this.#refresh();
                  });
    }

    /**
     * Attach one client and send it the current catalog.
     *
     * The listener receives exactly one `catalog:snapshot` first, then live `catalog:upsert` and
     * `catalog:remove` messages. The returned function detaches the client; it is safe to call
     * twice and before the snapshot arrived.
     */
    attach(listener: (message: CatalogEvent) => void): () => void {
        const attachment: Attachment = { listener, ready: false };
        this.#attachments.add(attachment);
        this.#logger.debug({ clients: this.#attachments.size }, "session catalog client attached");
        void this.#refresh().then(() => {
            if (this.#disposed || !this.#attachments.has(attachment)) {
                return;
            }
            this.#deliver(attachment, { snapshot: this.#snapshot(), type: "catalog:snapshot" });
            attachment.ready = true;
        });
        return () => {
            if (this.#attachments.delete(attachment)) {
                this.#logger.debug({ clients: this.#attachments.size }, "session catalog client detached");
            }
        };
    }

    /** Drop every attachment and the watcher subscription. A disposed catalog sends nothing. */
    dispose(): void {
        this.#disposed = true;
        this.#attachments.clear();
        this.#detachWatch?.();
        this.#logger.debug("session catalog disposed");
    }

    /**
     * File that holds `id`, as the last scan found it.
     *
     * The registry opens a runtime from this path and reads the working directory back from the
     * opened session, which is how `SessionManager.open` resolves it for Pi itself. A session this
     * server created is already known to the registry, so this resolves sessions left by an earlier
     * server run or by the Pi CLI, and it can lag a file that appeared since the last scan.
     */
    locate(id: SessionId): string | undefined {
        return this.#locations.get(id);
    }

    /**
     * Publish the runtime facts of one session to every attached client.
     *
     * The registry reports a runtime when it attaches, detaches, starts a run, and settles, and it
     * reports `idle` with no client when it releases the runtime. A row that the last scan did not
     * produce is only remembered: a session writes its file with the first message, so the scan that
     * finds the file builds the row with these facts.
     */
    publishFacts(id: SessionId, facts: SessionRuntimeFacts): void {
        const previous = this.#facts.get(id);
        if (
            previous !== undefined &&
            previous.attachedClients === facts.attachedClients &&
            previous.runtimeState === facts.runtimeState
        ) {
            return;
        }
        this.#facts.set(id, facts);
        const row = this.#rows.get(id);
        if (this.#disposed || row === undefined) {
            return;
        }
        // Overriding an existing key keeps its position, so the row still serializes like a scanned
        // one and `summariesEqual` compares two rows of the same shape.
        const next: SessionSummary = {
            ...row,
            attachedClients: facts.attachedClients,
            runtimeState: facts.runtimeState,
        };
        this.#rows.set(id, next);
        this.#publish([{ session: next, type: "catalog:upsert" }]);
    }

    /**
     * Record where a session file lives before any scan has seen it.
     *
     * A caller that just wrote a session needs its location resolvable at once, because a client
     * opens that session right after the answer. Its row can wait for the next scan.
     */
    async remember(id: SessionId, path: string): Promise<void> {
        // A scan that is already running read the directory before this file existed; waiting for it
        // keeps its result from replacing the entry afterwards.
        if (this.#pending !== null) {
            await this.#pending;
        }
        this.#locations.set(id, path);
    }

    #apply(infos: readonly SessionInfo[], durationMs: number): void {
        if (this.#disposed) {
            return;
        }
        // Rebuild in scan order: `SessionManager.listAll` sorts by activity, and patching a Map in
        // place would freeze the first scan's order forever.
        const rows = new Map<string, SessionSummary>();
        const locations = new Map<string, string>();
        for (const info of infos) {
            const summary = toSessionSummary(info);
            if (summary === null) {
                this.#logger.warn({ id: info.id, path: info.path }, "skipped a session whose id cannot travel");
                continue;
            }
            locations.set(info.id, info.path);
            const facts = this.#facts.get(info.id);
            rows.set(
                info.id,
                facts === undefined
                    ? summary
                    : { ...summary, attachedClients: facts.attachedClients, runtimeState: facts.runtimeState },
            );
        }

        const messages: CatalogEvent[] = [];
        for (const [id, row] of rows) {
            const previous = this.#rows.get(id);
            if (previous === undefined || !summariesEqual(previous, row)) {
                messages.push({ session: row, type: "catalog:upsert" });
            }
        }
        for (const id of this.#rows.keys()) {
            if (rows.has(id)) {
                continue;
            }
            messages.push({ id, type: "catalog:remove" });
            // The facts belong to the row that just went away. Facts of a session without a row are
            // kept, because a session writes its file only with the first message.
            this.#facts.delete(id);
        }

        this.#rows = rows;
        this.#locations = locations;
        // One line at startup tells an operator where the list came from and whether it is empty;
        // later scans stay at debug because a busy session triggers one per throttle window.
        if (!this.#scanned) {
            this.#scanned = true;
            this.#logger.info({ listDir: this.#listDir ?? null, sessions: rows.size }, "session catalog loaded");
        } else if (messages.length > 0) {
            this.#logger.debug(
                { changes: messages.length, durationMs, sessions: rows.size },
                "session catalog changed",
            );
        }
        this.#publish(messages);
    }

    #deliver(attachment: Attachment, message: CatalogEvent): void {
        try {
            attachment.listener(message);
        } catch (error) {
            this.#logger.warn({ err: error }, "session catalog listener failed");
        }
    }

    /** Send messages to every client that already received its snapshot. */
    #publish(messages: readonly CatalogEvent[]): void {
        for (const attachment of this.#attachments) {
            if (!attachment.ready) {
                continue;
            }
            for (const message of messages) {
                this.#deliver(attachment, message);
            }
        }
    }

    #refresh(): Promise<void> {
        if (this.#disposed) {
            return Promise.resolve();
        }
        if (this.#pending !== null) {
            return this.#pending;
        }
        const startedAt = Date.now();
        const run = this.#scan()
            .then(
                (infos) => {
                    this.#apply(infos, Date.now() - startedAt);
                },
                (error: unknown) => {
                    this.#logger.warn({ err: error }, "session catalog scan failed");
                },
            )
            .finally(() => {
                this.#pending = null;
            });
        this.#pending = run;
        return run;
    }

    async #scan(): Promise<SessionInfo[]> {
        return this.#listDir === undefined
            ? await SessionManager.listAll()
            : await SessionManager.listAll(this.#listDir);
    }

    #snapshot(): CatalogSnapshot {
        return { sessions: [...this.#rows.values()], updatedAtMs: this.#nowMs() };
    }
}

/**
 * True when both summaries carry the same row state.
 *
 * The rows are compared as serialized text instead of field by field: a field added to the
 * protocol schema is then compared automatically, and a forgotten field can no longer hide a
 * change. Only `toSessionSummary` produces these rows, so both sides always serialize in the same
 * key order.
 */
function summariesEqual(left: SessionSummary, right: SessionSummary): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}
