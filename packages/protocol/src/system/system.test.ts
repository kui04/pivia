import { describe, expect, it } from "vitest";

import {
    parseAuthLoginResponse,
    parseAuthLogoutResponse,
    parseAuthStatusResponse,
    parseDirectoryListResponse,
    parseHealthResponse,
} from "./index.ts";

describe("system codecs", () => {
    it("parses health and auth HTTP responses and rejects malformed payloads", () => {
        expect(parseHealthResponse({ status: "ok", version: "0.1.0" })).toEqual({ status: "ok", version: "0.1.0" });
        expect(parseHealthResponse({ status: "down", version: "0.1.0" })).toBeNull();
        expect(parseAuthStatusResponse({ authenticated: false, authRequired: true })).toEqual({
            authenticated: false,
            authRequired: true,
        });
        expect(parseAuthLoginResponse({ authenticated: true })).toEqual({ authenticated: true });
        expect(parseAuthLoginResponse({ authenticated: false })).toBeNull();
        expect(parseAuthLogoutResponse({ authenticated: false })).toEqual({ authenticated: false });
    });

    it("parses directory list responses and rejects malformed payloads", () => {
        expect(
            parseDirectoryListResponse({
                directories: ["repo", "docs"],
                parent: "/home",
                path: "/home/u",
                truncated: false,
            }),
        ).toEqual({
            directories: ["repo", "docs"],
            parent: "/home",
            path: "/home/u",
            truncated: false,
        });
        expect(parseDirectoryListResponse({ directories: [], parent: null, path: "/", truncated: false })).toEqual({
            directories: [],
            parent: null,
            path: "/",
            truncated: false,
        });
        expect(parseDirectoryListResponse({ directories: [], parent: null, path: "", truncated: false })).toBeNull();
        expect(parseDirectoryListResponse({ directories: [], parent: 123, path: "/", truncated: false })).toBeNull();
        expect(
            parseDirectoryListResponse({ directories: [123], parent: null, path: "/", truncated: false }),
        ).toBeNull();
        expect(parseDirectoryListResponse({ directories: [], parent: null, path: "/" })).toBeNull();
    });
});
