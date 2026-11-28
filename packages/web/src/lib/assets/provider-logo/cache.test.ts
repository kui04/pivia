import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";

import type { FetchLike } from "@/lib/transport";

import { createLazyDatabase } from "../../indexeddb/lazy";
import { createProviderLogoCacheOverDatabase, type ProviderLogoRuntimeOptions } from "./cache";
import { PROVIDER_LOGO_SCHEMA } from "./schema";

const OPENAI_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';
const PLACEHOLDER_PATH = "M9.8132 15.9038L9 18.75L8.1868 15.9038";
const PLACEHOLDER_SVG = `<svg viewBox="0 0 24 24"><path d="${PLACEHOLDER_PATH}" /></svg>`;

const fetchByUrl: FetchLike = (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(new Response(url.endsWith("/openai.svg") ? OPENAI_SVG : PLACEHOLDER_SVG, { status: 200 }));
};

function createCache(options: ProviderLogoRuntimeOptions = {}, factory = new IDBFactory()) {
    const database = createLazyDatabase(PROVIDER_LOGO_SCHEMA, { indexedDB: factory, keyRange: IDBKeyRange });
    return { cache: createProviderLogoCacheOverDatabase(database, options), database, factory };
}

describe("createProviderLogoCache", () => {
    it("caches SVGs, deduplicates fetches, and treats the placeholder as missing", async () => {
        let now = 1_000;
        const fetchMock = vi.fn(fetchByUrl);
        const { cache } = createCache({ fetch: fetchMock, nowMs: () => now, retryMs: 2_000, ttlMs: 10_000 });

        const [first, second] = await Promise.all([cache.load("openai"), cache.load("openai")]);
        expect(first).toEqual({ kind: "svg", svg: OPENAI_SVG });
        expect(second).toEqual(first);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        expect(await cache.load("unknown")).toEqual({ kind: "missing" });
        expect(await cache.load("unknown")).toEqual({ kind: "missing" });
        expect(fetchMock).toHaveBeenCalledTimes(2);

        now += 2_000;
        expect(await cache.load("unknown")).toEqual({ kind: "missing" });
        expect(fetchMock).toHaveBeenCalledTimes(3);

        now += 10_000;
        expect(await cache.load("openai")).toEqual({ kind: "svg", svg: OPENAI_SVG });
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it("does not fetch invalid provider slugs", async () => {
        const fetchMock = vi.fn(fetchByUrl);
        const { cache } = createCache({ fetch: fetchMock });

        expect(await cache.load("../secret")).toEqual({ kind: "missing" });
        expect(cache.getCached("../secret")).toEqual({ kind: "missing" });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("loads a persisted logo without a network fetch", async () => {
        const factory = new IDBFactory();
        const first = createCache({ fetch: vi.fn(fetchByUrl), nowMs: () => 1_000, ttlMs: 10_000 }, factory);
        expect(await first.cache.load("openai")).toEqual({ kind: "svg", svg: OPENAI_SVG });

        const fetchMock = vi.fn(() => Promise.resolve(new Response("", { status: 500 })));
        const second = createCache({ fetch: fetchMock, nowMs: () => 2_000, ttlMs: 10_000 }, factory);
        expect(second.cache.getCached("openai")).toBeNull();
        expect(await second.cache.load("openai")).toEqual({ kind: "svg", svg: OPENAI_SVG });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("clears one provider row", async () => {
        const factory = new IDBFactory();
        const first = createCache({ fetch: vi.fn(fetchByUrl), nowMs: () => 1_000, ttlMs: 10_000 }, factory);
        await first.cache.load("openai");
        await first.cache.clear("openai");
        expect(first.cache.getCached("openai")).toBeNull();

        const fetchMock = vi.fn(fetchByUrl);
        const second = createCache({ fetch: fetchMock, nowMs: () => 2_000, ttlMs: 10_000 }, factory);
        expect(await second.cache.load("openai")).toEqual({ kind: "svg", svg: OPENAI_SVG });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does not write a row back after clear during an in-flight load", async () => {
        let resolveFetch: (response: Response) => void = () => undefined;
        const pending = new Promise<Response>((resolve) => {
            resolveFetch = resolve;
        });
        const factory = new IDBFactory();
        const first = createCache({ fetch: () => pending, nowMs: () => 1_000, ttlMs: 10_000 }, factory);
        const load = first.cache.load("openai");
        await new Promise((resolve) => setTimeout(resolve, 0));
        await first.cache.clear("openai");
        resolveFetch(new Response(OPENAI_SVG, { status: 200 }));
        await load;

        const fetchMock = vi.fn(fetchByUrl);
        const second = createCache({ fetch: fetchMock, nowMs: () => 2_000, ttlMs: 10_000 }, factory);
        expect(await second.cache.load("openai")).toEqual({ kind: "svg", svg: OPENAI_SVG });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("clears every provider row", async () => {
        const factory = new IDBFactory();
        const first = createCache({ fetch: vi.fn(fetchByUrl), nowMs: () => 1_000, ttlMs: 10_000 }, factory);
        await first.cache.load("openai");
        await first.cache.clearAll();
        expect(first.cache.getCached("openai")).toBeNull();

        const fetchMock = vi.fn(fetchByUrl);
        const second = createCache({ fetch: fetchMock, nowMs: () => 2_000, ttlMs: 10_000 }, factory);
        expect(await second.cache.load("openai")).toEqual({ kind: "svg", svg: OPENAI_SVG });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
