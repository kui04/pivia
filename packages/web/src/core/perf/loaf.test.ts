import { describe, expect, it } from "vitest";

import { isLoafDiagnosticsRequested } from "./loaf";

describe("isLoafDiagnosticsRequested", () => {
    it("stays off by default and for unknown values", () => {
        expect(isLoafDiagnosticsRequested("")).toBe(false);
        expect(isLoafDiagnosticsRequested("?perf=")).toBe(false);
        expect(isLoafDiagnosticsRequested("?perf=other")).toBe(false);
        expect(isLoafDiagnosticsRequested("?perf=LOAF")).toBe(false);
    });

    it("enables only for the loaf value, even beside other parameters", () => {
        expect(isLoafDiagnosticsRequested("?perf=loaf")).toBe(true);
        expect(isLoafDiagnosticsRequested("?debug=1&perf=loaf")).toBe(true);
    });
});
