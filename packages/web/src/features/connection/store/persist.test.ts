import { describe, expect, it } from "vitest";

import { MAX_RECENT_HOSTS, parsePersistedConnection } from "./persist";

const EMPTY_SLICE = { lastHostUrl: null, recentHosts: [] };

describe("parsePersistedConnection", () => {
    it("returns the empty slice when the stored value is not a record", () => {
        for (const raw of [null, undefined, 42, "text", true, []]) {
            expect(parsePersistedConnection(raw)).toEqual(EMPTY_SLICE);
        }
    });

    it("normalizes stored host URLs into canonical base URLs", () => {
        expect(
            parsePersistedConnection({
                lastHostUrl: "  http://localhost:3000//  ",
                recentHosts: [{ httpBaseUrl: "https://pivia.example.com/sub/", lastConnectedAtMs: 5 }],
            }),
        ).toEqual({
            lastHostUrl: "http://localhost:3000",
            recentHosts: [{ httpBaseUrl: "https://pivia.example.com/sub", lastConnectedAtMs: 5 }],
        });
    });

    it("drops a last host URL that is not an HTTP or HTTPS address", () => {
        for (const lastHostUrl of ["ftp://files.example", "javascript:alert(1)", "   ", 7]) {
            expect(parsePersistedConnection({ lastHostUrl })).toEqual(EMPTY_SLICE);
        }
    });

    it("keeps a host whose timestamp is unusable and resets the timestamp to zero", () => {
        const expected = { httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 0 };

        for (const lastConnectedAtMs of [
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            -1,
            "12",
            null,
        ]) {
            expect(
                parsePersistedConnection({
                    recentHosts: [{ httpBaseUrl: "http://localhost:3000/", lastConnectedAtMs }],
                }),
            ).toEqual({ lastHostUrl: null, recentHosts: [expected] });
        }
    });

    it("keeps a host whose token is unusable and drops only the token", () => {
        expect(
            parsePersistedConnection({
                recentHosts: [{ httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 3, token: "bad token,comma" }],
            }),
        ).toEqual({
            lastHostUrl: null,
            recentHosts: [{ httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 3 }],
        });
    });

    it("drops entries that are not host records", () => {
        expect(
            parsePersistedConnection({ recentHosts: ["not-an-object", null, 42, ["http://localhost:3000"]] }),
        ).toEqual(EMPTY_SLICE);
        expect(parsePersistedConnection({ recentHosts: { 0: { httpBaseUrl: "http://localhost:3000" } } })).toEqual(
            EMPTY_SLICE,
        );
    });

    it("ignores host fields it does not know", () => {
        expect(
            parsePersistedConnection({
                lastHostUrl: "http://localhost:3000",
                recentHosts: [{ favorite: true, httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 8 }],
            }),
        ).toEqual({
            lastHostUrl: "http://localhost:3000",
            recentHosts: [{ httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 8 }],
        });
    });

    it("keeps the most recent entry of each host URL", () => {
        expect(
            parsePersistedConnection({
                recentHosts: [
                    { httpBaseUrl: "http://localhost:3000/", lastConnectedAtMs: 5, token: "old_token" },
                    { httpBaseUrl: "http://localhost:3001", lastConnectedAtMs: 9 },
                    { httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 7, token: "new_token" },
                ],
            }).recentHosts,
        ).toEqual([
            { httpBaseUrl: "http://localhost:3001", lastConnectedAtMs: 9 },
            { httpBaseUrl: "http://localhost:3000", lastConnectedAtMs: 7, token: "new_token" },
        ]);
    });

    it("sorts by last connection and caps the history", () => {
        const hosts = Array.from({ length: MAX_RECENT_HOSTS + 3 }, (_, index) => ({
            httpBaseUrl: `http://localhost:${3000 + index}`,
            lastConnectedAtMs: index,
        }));

        const { recentHosts } = parsePersistedConnection({ recentHosts: hosts });

        expect(recentHosts).toHaveLength(MAX_RECENT_HOSTS);
        expect(recentHosts[0]).toEqual({ httpBaseUrl: "http://localhost:3014", lastConnectedAtMs: 14 });
        expect(recentHosts.at(-1)).toEqual({ httpBaseUrl: "http://localhost:3003", lastConnectedAtMs: 3 });
    });
});
