import type { SessionSummary } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import type { CatalogRow } from "./pending.ts";

import { CatalogPending } from "./pending.ts";

/** Everything the pending list hands over, in write order. */
function drain(pending: CatalogPending): CatalogRow[] {
    const rows: CatalogRow[] = [];
    for (let row = pending.take(); row !== undefined; row = pending.take()) {
        rows.push(row);
    }
    return rows;
}

function summary(id: string, runtimeState: SessionSummary["runtimeState"] = "idle"): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 0,
        cwd: "/repo",
        firstMessage: `first ${id}`,
        id,
        name: null,
        runtimeState,
    };
}

function upsert(id: string, runtimeState: SessionSummary["runtimeState"] = "idle"): CatalogRow {
    return { session: summary(id, runtimeState), type: "catalog:upsert" };
}

describe("CatalogPending", () => {
    it("keeps one row per session, because a row is complete", () => {
        const pending = new CatalogPending();

        pending.add(upsert("a", "streaming"));
        pending.add(upsert("a", "idle"));

        expect(pending.size).toBe(1);
        expect(drain(pending)).toEqual([upsert("a", "idle")]);
    });

    it("lets the newest message of a session decide, whichever kind it is", () => {
        const pending = new CatalogPending();

        pending.add(upsert("a"));
        pending.add({ id: "a", type: "catalog:remove" });

        expect(drain(pending)).toEqual([{ id: "a", type: "catalog:remove" }]);
    });

    it("keeps the position of a session that changed again", () => {
        const pending = new CatalogPending();

        pending.add(upsert("a", "streaming"));
        pending.add(upsert("b"));
        pending.add(upsert("a", "idle"));

        expect(drain(pending)).toEqual([upsert("a", "idle"), upsert("b")]);
    });

    it("reports nothing waiting after a clear", () => {
        const pending = new CatalogPending();

        pending.add(upsert("a"));
        pending.clear();

        expect(pending.size).toBe(0);
        expect(pending.take()).toBeUndefined();
    });
});
