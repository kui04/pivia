import { Type } from "typebox";
import { describe, expect, it } from "vitest";

import { buildEndpointUrl, defineHttpEndpoint } from "./endpoint.ts";

const sessionDetail = defineHttpEndpoint({
    method: "GET",
    path: "/api/sessions/:id",
    public: false,
    schema: {
        params: Type.Object({ id: Type.String() }),
        response: { 200: Type.Object({}) },
    },
});

describe("buildEndpointUrl", () => {
    it("returns the pattern unchanged when it has no path parameters", () => {
        const health = defineHttpEndpoint({
            method: "GET",
            path: "/api/health",
            public: true,
            schema: { response: { 200: Type.Object({}) } },
        });

        expect(buildEndpointUrl(health, {})).toBe("/api/health");
    });

    it("escapes path parameters", () => {
        expect(buildEndpointUrl(sessionDetail, { id: "a b/c" })).toBe("/api/sessions/a%20b%2Fc");
    });

    it("appends query parameters only when they exist", () => {
        expect(buildEndpointUrl(sessionDetail, { id: "s1" }, new URLSearchParams())).toBe("/api/sessions/s1");
        expect(buildEndpointUrl(sessionDetail, { id: "s1" }, new URLSearchParams({ since: "e1" }))).toBe(
            "/api/sessions/s1?since=e1",
        );
    });

    it("throws when a pattern parameter has no value", () => {
        expect(() => buildEndpointUrl(sessionDetail, {} as { id: string })).toThrow(
            'Missing path parameter "id" for /api/sessions/:id.',
        );
    });
});
