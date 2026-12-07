import { type CacheBudget, type PinnedSessionKey, sessionCompositeKey, type SessionEvictionCandidate } from "../types";

/** Default soft cache budget: 50 MiB total across at most 100 sessions. */
export const DEFAULT_CACHE_BUDGET: CacheBudget = {
    maxSessions: 100,
    maxTotalBytes: 50 * 1024 * 1024,
};

/**
 * Compute which unpinned sessions should be evicted (oldest `lastAccessedAtMs` first) to satisfy `budget`.
 */
export function planSessionEviction(
    candidates: readonly SessionEvictionCandidate[],
    budget: CacheBudget,
    pinned: readonly PinnedSessionKey[],
): readonly PinnedSessionKey[] {
    let totalSessions = candidates.length;
    let totalBytes = 0;
    for (const candidate of candidates) {
        totalBytes += safeBytes(candidate.approxBytes);
    }

    if (totalSessions <= budget.maxSessions && totalBytes <= budget.maxTotalBytes) {
        return [];
    }

    const pinnedKeys = new Set(pinned.map((key) => sessionCompositeKey(key.hostId, key.sessionId)));
    const evictable = candidates
        .filter((candidate) => !pinnedKeys.has(sessionCompositeKey(candidate.hostId, candidate.sessionId)))
        .sort((a, b) => {
            if (a.lastAccessedAtMs !== b.lastAccessedAtMs) {
                return a.lastAccessedAtMs - b.lastAccessedAtMs;
            }
            if (a.hostId !== b.hostId) {
                return a.hostId < b.hostId ? -1 : 1;
            }
            if (a.sessionId !== b.sessionId) {
                return a.sessionId < b.sessionId ? -1 : 1;
            }
            return 0;
        });

    const evicted: PinnedSessionKey[] = [];
    for (const candidate of evictable) {
        if (totalSessions <= budget.maxSessions && totalBytes <= budget.maxTotalBytes) {
            break;
        }
        evicted.push({ hostId: candidate.hostId, sessionId: candidate.sessionId });
        totalSessions -= 1;
        totalBytes -= safeBytes(candidate.approxBytes);
    }

    return evicted;
}

function safeBytes(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
}
