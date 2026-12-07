import { InvalidArgumentError } from "commander";
import { describe, expect, it } from "vitest";

import { isLoopbackAddress, parseHost, toServeOptions } from "./options.ts";

describe("parseHost", () => {
    it("trims the address", () => {
        expect(parseHost("  0.0.0.0  ")).toBe("0.0.0.0");
    });

    it("passes any other value through for the resolver to judge", () => {
        // `listen` reports `getaddrinfo ENOTFOUND <value>` for these, so they are not rejected here.
        for (const host of ["localhost", "my-box.local", "::1", "fe80::1%eth0", "localhost:3000", "[::1]"]) {
            expect(parseHost(host)).toBe(host);
        }
    });

    it("rejects a blank address, which would bind every interface", () => {
        expect(() => parseHost("   ")).toThrow(InvalidArgumentError);
    });
});

describe("toServeOptions", () => {
    const flags = { auth: true, host: "127.0.0.1", logLevel: "info" as const, port: 3141 };

    it("generates a password unless --no-auth was passed", () => {
        expect(toServeOptions(flags)).toEqual({
            auth: { kind: "generated" },
            host: "127.0.0.1",
            logLevel: "info",
            port: 3141,
        });
        expect(toServeOptions({ ...flags, auth: false })).toMatchObject({ auth: { kind: "disabled" } });
    });
});

describe("isLoopbackAddress", () => {
    it("recognises the loopback spellings", () => {
        for (const host of ["127.0.0.1", "127.8.9.10", "localhost", "LOCALHOST", "::1", " 127.0.0.1 "]) {
            expect(isLoopbackAddress(host)).toBe(true);
        }
    });

    it("treats every other address as reachable from the network", () => {
        for (const host of ["0.0.0.0", "::", "192.168.1.5", "10.0.0.1", "example.com"]) {
            expect(isLoopbackAddress(host)).toBe(false);
        }
    });
});
