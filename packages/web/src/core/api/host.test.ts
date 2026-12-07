import { describe, expect, it } from "vitest";

import { normalizeHostAddress, parseHostAddress } from "./host";

describe("parseHostAddress", () => {
    it("defaults loopback hosts to http:// and ws://", () => {
        expect(parseHostAddress("localhost:3000")).toEqual({
            host: {
                httpBaseUrl: "http://localhost:3000",
                wsUrl: "ws://localhost:3000/ws",
            },
            ok: true,
        });

        expect(parseHostAddress("127.0.0.1:4123/")).toEqual({
            host: {
                httpBaseUrl: "http://127.0.0.1:4123",
                wsUrl: "ws://127.0.0.1:4123/ws",
            },
            ok: true,
        });

        expect(parseHostAddress("[::1]:8080")).toEqual({
            host: {
                httpBaseUrl: "http://[::1]:8080",
                wsUrl: "ws://[::1]:8080/ws",
            },
            ok: true,
        });
    });

    it("defaults remote hosts to https:// and wss://", () => {
        expect(parseHostAddress("  my-mac.tail123.ts.net  ")).toEqual({
            host: {
                httpBaseUrl: "https://my-mac.tail123.ts.net",
                wsUrl: "wss://my-mac.tail123.ts.net/ws",
            },
            ok: true,
        });
    });

    it("preserves explicit schemes and non-root base paths without trailing slashes", () => {
        expect(parseHostAddress("http://192.168.1.10:3000/pivia///")).toEqual({
            host: {
                httpBaseUrl: "http://192.168.1.10:3000/pivia",
                wsUrl: "ws://192.168.1.10:3000/pivia/ws",
            },
            ok: true,
        });

        expect(parseHostAddress("https://pivia.example.com/sub")).toEqual({
            host: {
                httpBaseUrl: "https://pivia.example.com/sub",
                wsUrl: "wss://pivia.example.com/sub/ws",
            },
            ok: true,
        });
    });

    it("rejects empty, unsupported scheme, credential, query, and hash inputs", () => {
        expect(parseHostAddress("   ").ok).toBe(false);
        expect(parseHostAddress("ws://localhost:3000").ok).toBe(false);
        expect(parseHostAddress("ftp://example.com").ok).toBe(false);
        expect(parseHostAddress("https://user:pass@example.com").ok).toBe(false);
        expect(parseHostAddress("https://example.com?foo=bar").ok).toBe(false);
        expect(parseHostAddress("https://example.com#hash").ok).toBe(false);
        expect(parseHostAddress("not a valid host").ok).toBe(false);
    });
});

describe("normalizeHostAddress", () => {
    it("throws a descriptive error for invalid addresses", () => {
        expect(() => normalizeHostAddress("")).toThrow("Host address is required.");
    });
});
