import { describe, expect, it, vi } from "vitest";

import { createMemoryStateStorage } from "@/core/storage";

import { createProviderLogoCache, isPlaceholderProviderSvg, parseProviderId } from "./logos";

describe("provider logo cache", () => {
    it("validates provider ids and ignores models.dev placeholder sparkles", () => {
        expect(parseProviderId("anthropic")).toBe("anthropic");
        expect(parseProviderId("../secret")).toBeNull();
        expect(isPlaceholderProviderSvg('<svg><path d="M9.8132 15.9038L9 18.75L8.1868 15.9038"/></svg>')).toBe(true);
    });

    it("caches resolved SVG logos in memory and injected storage and deduplicates fetches", async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValue(
                new Response('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>', { status: 200 }),
            );
        const storage = createMemoryStateStorage();
        const cache = createProviderLogoCache({ fetch: fetchMock, storage });

        const [first, second] = await Promise.all([cache.load("anthropic"), cache.load("anthropic")]);
        expect(first).toEqual(second);
        expect(first.kind).toBe("svg");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(cache.getCached("anthropic")).toEqual(first);
    });
});
