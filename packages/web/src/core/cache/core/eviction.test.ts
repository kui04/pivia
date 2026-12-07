import { describe, expect, it } from "vitest";

import type { CacheBudget, SessionEvictionCandidate } from "../types";

import { planSessionEviction } from "./eviction";

function candidate(
    hostId: string,
    sessionId: string,
    lastAccessedAtMs: number,
    approxBytes = 100,
): SessionEvictionCandidate {
    return { approxBytes, hostId, lastAccessedAtMs, sessionId };
}

describe("planSessionEviction", () => {
    const budget: CacheBudget = { maxSessions: 3, maxTotalBytes: 500 };

    it("returns an empty list when within session count and byte budgets", () => {
        const candidates = [candidate("h1", "s1", 10, 200), candidate("h1", "s2", 20, 300)];
        expect(planSessionEviction(candidates, budget, [])).toEqual([]);
    });

    it("evicts the oldest sessions when maxSessions is exceeded", () => {
        const candidates = [
            candidate("h1", "s2", 20, 50),
            candidate("h1", "s1", 10, 50),
            candidate("h1", "s4", 40, 50),
            candidate("h1", "s3", 30, 50),
        ];

        expect(planSessionEviction(candidates, budget, [])).toEqual([{ hostId: "h1", sessionId: "s1" }]);
    });

    it("evicts oldest sessions until byte budget is satisfied", () => {
        const candidates = [
            candidate("h1", "s1", 10, 300),
            candidate("h1", "s2", 20, 250),
            candidate("h1", "s3", 30, 200),
        ];

        expect(planSessionEviction(candidates, budget, [])).toEqual([{ hostId: "h1", sessionId: "s1" }]);
    });

    it("breaks equal timestamp ties deterministically by hostId then sessionId", () => {
        const candidates = [
            candidate("h2", "s1", 10, 100),
            candidate("h1", "s2", 10, 100),
            candidate("h1", "s1", 10, 100),
            candidate("h3", "s1", 20, 100),
        ];

        expect(planSessionEviction(candidates, { maxSessions: 2, maxTotalBytes: 1000 }, [])).toEqual([
            { hostId: "h1", sessionId: "s1" },
            { hostId: "h1", sessionId: "s2" },
        ]);
    });

    it("skips pinned sessions scoped by (hostId, sessionId)", () => {
        const candidates = [
            candidate("h1", "s1", 10, 300),
            candidate("h2", "s1", 20, 300),
            candidate("h1", "s2", 30, 150),
        ];

        expect(planSessionEviction(candidates, budget, [{ hostId: "h1", sessionId: "s1" }])).toEqual([
            { hostId: "h2", sessionId: "s1" },
        ]);
    });

    it("returns an empty list when all candidates are pinned", () => {
        const candidates = [candidate("h1", "s1", 10, 600)];
        expect(planSessionEviction(candidates, budget, [{ hostId: "h1", sessionId: "s1" }])).toEqual([]);
    });
});
