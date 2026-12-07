import { WS_AUTH_TOKEN_PROTOCOL_PREFIX, WS_SUBPROTOCOL } from "@pivia/protocol";
import { describe, expect, it } from "vitest";

import { readBearerToken, readRequestSessionToken, readWsSubprotocolToken } from "./token.ts";

describe("readBearerToken", () => {
    it("extracts a bearer token case-insensitively", () => {
        expect(readBearerToken("Bearer secret-123")).toBe("secret-123");
        expect(readBearerToken("bearer   secret-123  ")).toBe("secret-123");
    });

    it("rejects missing, non-bearer, empty, or whitespace-containing tokens", () => {
        expect(readBearerToken(undefined)).toBeUndefined();
        expect(readBearerToken("")).toBeUndefined();
        expect(readBearerToken("Basic abc")).toBeUndefined();
        expect(readBearerToken("Bearer ")).toBeUndefined();
        expect(readBearerToken("Bearer two parts")).toBeUndefined();
    });
});

describe("readWsSubprotocolToken", () => {
    it("extracts the token suffix from single or array headers", () => {
        expect(readWsSubprotocolToken(`${WS_SUBPROTOCOL}, ${WS_AUTH_TOKEN_PROTOCOL_PREFIX}ws-tok`)).toBe("ws-tok");
        expect(readWsSubprotocolToken([WS_SUBPROTOCOL, `${WS_AUTH_TOKEN_PROTOCOL_PREFIX}ws-tok`])).toBe("ws-tok");
    });

    it("ignores missing headers, unrelated subprotocols, and malformed tokens", () => {
        expect(readWsSubprotocolToken(undefined)).toBeUndefined();
        expect(readWsSubprotocolToken(WS_SUBPROTOCOL)).toBeUndefined();
        expect(readWsSubprotocolToken(`${WS_SUBPROTOCOL}, ${WS_AUTH_TOKEN_PROTOCOL_PREFIX}`)).toBeUndefined();
        expect(readWsSubprotocolToken(`${WS_AUTH_TOKEN_PROTOCOL_PREFIX}bad token`)).toBeUndefined();
    });
});

describe("readRequestSessionToken", () => {
    it("prefers bearer over ws subprotocol and ignores ws subprotocol on regular HTTP requests", () => {
        expect(
            readRequestSessionToken({
                authorization: "Bearer bearer-tok",
                "sec-websocket-protocol": `${WS_SUBPROTOCOL}, ${WS_AUTH_TOKEN_PROTOCOL_PREFIX}ws-tok`,
                upgrade: "websocket",
            }),
        ).toBe("bearer-tok");

        expect(
            readRequestSessionToken({
                "sec-websocket-protocol": `${WS_SUBPROTOCOL}, ${WS_AUTH_TOKEN_PROTOCOL_PREFIX}ws-tok`,
                upgrade: "websocket",
            }),
        ).toBe("ws-tok");

        expect(
            readRequestSessionToken({
                "sec-websocket-protocol": `${WS_SUBPROTOCOL}, ${WS_AUTH_TOKEN_PROTOCOL_PREFIX}ws-tok`,
            }),
        ).toBeUndefined();

        expect(readRequestSessionToken({})).toBeUndefined();
    });
});
