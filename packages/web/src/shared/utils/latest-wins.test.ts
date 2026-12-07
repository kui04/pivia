import { describe, expect, it } from "vitest";

import { createLatestWins } from "./latest-wins";

describe("createLatestWins", () => {
    it("aborts the previous signal and invalidates older opIds when a newer operation begins", () => {
        const latest = createLatestWins();

        const first = latest.begin();
        expect(latest.isCurrent(first.opId)).toBe(true);
        expect(first.signal.aborted).toBe(false);

        const second = latest.begin();
        expect(first.signal.aborted).toBe(true);
        expect(latest.isCurrent(first.opId)).toBe(false);
        expect(latest.isCurrent(second.opId)).toBe(true);
        expect(second.signal.aborted).toBe(false);

        latest.finish(first.opId);
        expect(latest.isCurrent(second.opId)).toBe(true);

        latest.cancel();
        expect(second.signal.aborted).toBe(true);
        expect(latest.isCurrent(second.opId)).toBe(false);
    });
});
