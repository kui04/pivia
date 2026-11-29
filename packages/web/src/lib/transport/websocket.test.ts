import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeWebSocket } from "@/test/fake-socket";

import { buildWebSocketUrl, defaultWebSocketConstructor } from "./websocket";

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("buildWebSocketUrl", () => {
    it("maps http to ws and https to wss", () => {
        expect(buildWebSocketUrl("/ws/workspace", "http://127.0.0.1:3141/workspace")).toBe(
            "ws://127.0.0.1:3141/ws/workspace",
        );
        expect(buildWebSocketUrl("/ws/workspace", "https://pivia.example.com/workspace")).toBe(
            "wss://pivia.example.com/ws/workspace",
        );
    });

    it("keeps the endpoint query and drops the page fragment", () => {
        expect(buildWebSocketUrl("/ws/sessions/s1?epoch=e1&afterSeq=3", "https://example.test/workspace?x=1#top")).toBe(
            "wss://example.test/ws/sessions/s1?epoch=e1&afterSeq=3",
        );
    });

    it("uses the page location when no page URL is passed", () => {
        vi.stubGlobal("location", new URL("http://localhost:5173/workspace"));

        expect(buildWebSocketUrl("/ws/workspace")).toBe("ws://localhost:5173/ws/workspace");
    });

    it("throws outside a browser when no page URL is passed", () => {
        expect(globalThis.location).toBeUndefined();
        expect(() => buildWebSocketUrl("/ws/workspace")).toThrow("A WebSocket URL is required outside the browser.");
    });
});

describe("defaultWebSocketConstructor", () => {
    it("returns the global WebSocket constructor", () => {
        vi.stubGlobal("WebSocket", FakeWebSocket);

        expect(defaultWebSocketConstructor()).toBe(FakeWebSocket);
    });

    it("throws when WebSocket is unavailable", () => {
        vi.stubGlobal("WebSocket", undefined);

        expect(() => defaultWebSocketConstructor()).toThrow("WebSocket is not available in this environment.");
    });
});
