import type { SessionId } from "@pivia/protocol";

import type { PendingMessages } from "../ws/queue.ts";
import type { CatalogEvent } from "./catalog.ts";

/** One row message: a session is described by its latest row, never by a sequence of them. */
export type CatalogRow = Extract<CatalogEvent, { type: "catalog:remove" | "catalog:upsert" }>;

/**
 * Rows waiting for one catalog client, one per session.
 *
 * `Map` carries the invariant instead of a search doing it: a session has at most one pending row,
 * a later change replaces the earlier one, and both the write and the read cost nothing that grows
 * with the catalog. Rows of different sessions are independent, so their relative order is free and
 * `Map` keeps the position of an updated key.
 */
export class CatalogPending implements PendingMessages<CatalogRow> {
    get size(): number {
        return this.#rows.size;
    }

    #rows = new Map<SessionId, CatalogRow>();

    add(message: CatalogRow): void {
        // A row is complete, so the newest message for its session is the only one worth sending.
        this.#rows.set(message.type === "catalog:remove" ? message.id : message.session.id, message);
    }

    clear(): void {
        this.#rows.clear();
    }

    take(): CatalogRow | undefined {
        const first = this.#rows.entries().next();
        if (first.done) {
            return undefined;
        }
        const [id, row] = first.value;
        this.#rows.delete(id);
        return row;
    }
}
