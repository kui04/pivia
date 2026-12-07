import { describe, expect, it } from "vitest";

import { resolveLanguage } from "./languages";

describe("resolveLanguage", () => {
    it("resolves grammar ids and aliases without case sensitivity", () => {
        expect(resolveLanguage("typescript")?.id).toBe("typescript");
        expect(resolveLanguage("TS")?.id).toBe("typescript");
        expect(resolveLanguage("tsx")?.id).toBe("tsx");
    });

    it("returns undefined for a grammar that Shiki does not ship", () => {
        expect(resolveLanguage("not-a-language")).toBeUndefined();
    });
});
