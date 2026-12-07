import type { Static } from "typebox";

import { describe, expect, expectTypeOf, it } from "vitest";

import { HTTP_ENDPOINTS, WS_ENDPOINTS } from "./index.ts";

type WsClientMessageType = Static<typeof WS_ENDPOINTS.client.clientMessages>["type"];
type WsServerMessageType = Static<typeof WS_ENDPOINTS.client.messages>["type"];

describe("HTTP_ENDPOINTS", () => {
    it("registers no two endpoints on the same method and path", () => {
        const registered = Object.values(HTTP_ENDPOINTS).map((endpoint) => `${endpoint.method} ${endpoint.path}`);

        expect(new Set(registered).size).toBe(registered.length);
    });

    it("keeps only auth, health, fs, branch, and transcript HTTP endpoints", () => {
        expect(Object.keys(HTTP_ENDPOINTS).sort()).toEqual([
            "authLogin",
            "authLogout",
            "authStatus",
            "fsDirectories",
            "health",
            "sessionBranch",
            "sessionTranscript",
        ]);
    });
});

describe("WS_ENDPOINTS", () => {
    it("registers a single multiplexed client endpoint at /ws", () => {
        const registered = Object.values(WS_ENDPOINTS).map((endpoint) => endpoint.path);

        expect(registered).toEqual(["/ws"]);
        expect(WS_ENDPOINTS.client.path).toBe("/ws");
    });

    it("exposes every client WebSocket message by literal type", () => {
        expectTypeOf<WsClientMessageType>().toEqualTypeOf<
            | "heartbeat"
            | "session:attach"
            | "session:command"
            | "session:create"
            | "session:detach"
            | "session:ui-response"
        >();
    });

    it("exposes every server WebSocket message by literal type", () => {
        expectTypeOf<WsServerMessageType>().toEqualTypeOf<
            | "catalog:remove"
            | "catalog:snapshot"
            | "catalog:upsert"
            | "heartbeat"
            | "session:attached"
            | "session:closed"
            | "session:command-result"
            | "session:created"
            | "session:detached"
            | "session:event"
            | "session:extension-error"
            | "session:replaced"
            | "session:snapshot"
            | "session:state"
            | "session:transcript"
            | "session:ui-request"
            | "session:ui-resolved"
            | "session:ui-response-result"
            | "ws:error"
        >();
    });
});
