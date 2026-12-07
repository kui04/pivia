import type { SessionSummary } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import { installFakeIndexedDb } from "@/test/idb";

import { CacheExecutor } from "../storage/executor";
import { CatalogRepository } from "./catalog";

installFakeIndexedDb();

function makeRepo(nowMs: () => number = () => 5000): {
    readonly executor: CacheExecutor;
    readonly repo: CatalogRepository;
} {
    const executor = new CacheExecutor({
        budget: { maxSessions: 10, maxTotalBytes: 10_000 },
        dbName: `test-catalog-${Math.random().toString(36).slice(2)}`,
    });
    return { executor, repo: new CatalogRepository(executor, nowMs) };
}

function makeSummary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 1000,
        cwd: "/repo",
        firstMessage: `first-${id}`,
        id,
        name: null,
        runtimeState: "idle",
        ...overrides,
    };
}

describe("CatalogRepository", () => {
    it("reads miss initially, persists snapshots, and supports upsert and remove", async () => {
        let now = 100;
        const { executor, repo } = makeRepo(() => now);

        expect(await repo.read("h1")).toEqual({ kind: "miss" });

        const s1 = makeSummary("s1");
        const s2 = makeSummary("s2", { name: "Two" });
        await repo.replaceSnapshot("h1", { sessions: [s1, s2], updatedAtMs: 50 });
        expect(await repo.read("h1")).toEqual({
            kind: "hit",
            value: { sessions: [s1, s2], updatedAtMs: 50 },
        });

        now = 200;
        const s2Updated = makeSummary("s2", { attachedClients: 1, name: "Two-v2", runtimeState: "streaming" });
        const s3 = makeSummary("s3");
        await repo.upsertSession("h1", s2Updated);
        await repo.upsertSession("h1", s3, 250);
        expect(await repo.read("h1")).toEqual({
            kind: "hit",
            value: { sessions: [s1, s2Updated, s3], updatedAtMs: 250 },
        });

        await repo.removeSession("h1", "s1", 300);
        expect(await repo.read("h1")).toEqual({
            kind: "hit",
            value: { sessions: [s2Updated, s3], updatedAtMs: 300 },
        });

        executor.close();
    });

    it("isolates catalogs across hosts and returns miss on corrupt records", async () => {
        const { executor, repo } = makeRepo();

        await repo.replaceSnapshot("h1", { sessions: [makeSummary("s1")], updatedAtMs: 10 });
        await repo.replaceSnapshot("h2", { sessions: [makeSummary("s2")], updatedAtMs: 20 });

        expect(await repo.read("h1")).toEqual({
            kind: "hit",
            value: { sessions: [makeSummary("s1")], updatedAtMs: 10 },
        });
        expect(await repo.read("h2")).toEqual({
            kind: "hit",
            value: { sessions: [makeSummary("s2")], updatedAtMs: 20 },
        });

        await executor.write(["catalogs"], async (tx) => {
            await tx.objectStore("catalogs").put({
                hostId: "h1",
                sessions: [{ broken: true }] as unknown as SessionSummary[],
                updatedAtMs: 99,
            });
        });
        expect(await repo.read("h1")).toEqual({ kind: "miss" });

        executor.close();
    });
});
