import type { Static } from "typebox";

import { describe, expect, expectTypeOf, it } from "vitest";

import { HTTP_ENDPOINTS, WS_ENDPOINTS } from "./index.ts";

type SessionClientMessageType = Static<typeof WS_ENDPOINTS.session.clientMessages>["type"];
type SessionMessageType = Static<typeof WS_ENDPOINTS.session.messages>["type"];
type WorkspaceClientMessageType = Static<typeof WS_ENDPOINTS.workspace.clientMessages>["type"];
type WorkspaceMessageType = Static<typeof WS_ENDPOINTS.workspace.messages>["type"];

describe("HTTP_ENDPOINTS", () => {
    it("registers no two endpoints on the same method and path", () => {
        const registered = Object.values(HTTP_ENDPOINTS).map((endpoint) => `${endpoint.method} ${endpoint.path}`);

        expect(new Set(registered).size).toBe(registered.length);
    });
});

describe("WS_ENDPOINTS", () => {
    it("registers no two endpoints on the same path", () => {
        const registered = Object.values(WS_ENDPOINTS).map((endpoint) => endpoint.path);

        expect(new Set(registered).size).toBe(registered.length);
    });

    it("exposes every session message by literal type", () => {
        expectTypeOf<SessionMessageType>().toEqualTypeOf<
            | "heartbeat"
            | "session:error"
            | "session:event"
            | "session:extension-error"
            | "session:replaced"
            | "session:snapshot"
            | "session:state"
            | "session:transcript"
            | "session:ui-request"
            | "session:ui-resolved"
        >();
    });

    it("gives the creating socket the same messages as an attached one", () => {
        expect(WS_ENDPOINTS.sessionNew.messages).toBe(WS_ENDPOINTS.session.messages);
        expect(WS_ENDPOINTS.sessionNew.clientMessages).toBe(WS_ENDPOINTS.session.clientMessages);
    });

    it("exposes every catalog message by literal type", () => {
        expectTypeOf<WorkspaceMessageType>().toEqualTypeOf<
            "catalog:remove" | "catalog:snapshot" | "catalog:upsert" | "heartbeat"
        >();
    });

    it("lets a client send the heartbeat on every stream", () => {
        expectTypeOf<SessionClientMessageType>().toEqualTypeOf<"heartbeat">();
        expectTypeOf<WorkspaceClientMessageType>().toEqualTypeOf<"heartbeat">();
    });
});
