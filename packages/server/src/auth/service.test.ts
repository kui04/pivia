import { describe, expect, it } from "vitest";

import type { LoginResult } from "./service.ts";

import { AuthService, generatePassword, MAX_ACTIVE_SESSIONS } from "./service.ts";

const PASSWORD = "correct-horse-battery";

const CLIENT = "203.0.113.7";

function acceptedToken(result: LoginResult): string {
    if (result.kind !== "accepted") {
        throw new Error(`Expected an accepted login, received ${result.kind}.`);
    }
    return result.token;
}

function createService(
    clock: () => number,
    overrides: { readonly maxFailures?: number; readonly sessionTtlMs?: number } = {},
): AuthService {
    return new AuthService({
        kind: "password",
        nowMs: clock,
        password: PASSWORD,
        rateWindowMs: 60_000,
        ...overrides,
    });
}

describe("AuthService", () => {
    it("reports whether authentication is required", () => {
        expect(createService(() => 0).required).toBe(true);
        expect(new AuthService({ kind: "disabled" }).required).toBe(false);
    });

    it("accepts the startup password and issues a valid session", () => {
        const service = createService(() => 0);

        const token = acceptedToken(service.login(PASSWORD, CLIENT));

        expect(token.length).toBeGreaterThan(0);
        expect(service.isSessionValid(token)).toBe(true);
    });

    it("rejects a wrong password without issuing a session", () => {
        const service = createService(() => 0);

        expect(service.login("wrong-password", CLIENT)).toEqual({ kind: "invalid-credentials" });
        expect(service.isSessionValid(undefined)).toBe(false);
        expect(service.isSessionValid("")).toBe(false);
        expect(service.isSessionValid("unissued-token")).toBe(false);
    });

    it("accepts every session when authentication is disabled", () => {
        const service = new AuthService({ kind: "disabled" });

        expect(acceptedToken(service.login("anything", CLIENT)).length).toBeGreaterThan(0);
        expect(service.isSessionValid(undefined)).toBe(true);
        expect(service.isSessionValid("unissued-token")).toBe(true);
    });

    it("expires a session after its lifetime", () => {
        let now = 0;
        const service = createService(() => now, { sessionTtlMs: 1000 });
        const token = acceptedToken(service.login(PASSWORD, CLIENT));

        now = 999;
        expect(service.isSessionValid(token)).toBe(true);

        now = 1000;
        expect(service.isSessionValid(token)).toBe(false);
    });

    it("revokes a session on logout and ignores unknown tokens", () => {
        const service = createService(() => 0);
        const token = acceptedToken(service.login(PASSWORD, CLIENT));

        service.logout(undefined);
        service.logout("unissued-token");
        expect(service.isSessionValid(token)).toBe(true);

        service.logout(token);
        expect(service.isSessionValid(token)).toBe(false);
    });

    it("limits failed attempts per client and reports the wait", () => {
        let now = 0;
        const service = createService(() => now, { maxFailures: 3 });

        for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(service.login("wrong-password", CLIENT)).toEqual({ kind: "invalid-credentials" });
        }

        const blocked = service.login("wrong-password", CLIENT);
        expect(blocked.kind).toBe("rate-limited");
        if (blocked.kind !== "rate-limited") {
            throw new Error("Expected the fourth attempt to be limited.");
        }
        expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

        // A spent budget blocks the right password too, otherwise the limit would leak the answer.
        expect(service.login(PASSWORD, CLIENT).kind).toBe("rate-limited");

        // Another client keeps its own budget.
        expect(service.login(PASSWORD, "198.51.100.4").kind).toBe("accepted");

        now = 60_000;
        expect(service.login(PASSWORD, CLIENT).kind).toBe("accepted");
    });

    it("clears the failure budget after a successful login", () => {
        const service = createService(() => 0, { maxFailures: 2 });

        expect(service.login("wrong-password", CLIENT).kind).toBe("invalid-credentials");
        expect(service.login(PASSWORD, CLIENT).kind).toBe("accepted");

        expect(service.login("wrong-password", CLIENT).kind).toBe("invalid-credentials");
        expect(service.login("wrong-password", CLIENT).kind).toBe("invalid-credentials");
        expect(service.login("wrong-password", CLIENT).kind).toBe("rate-limited");
    });

    it("evicts the oldest session when the cap is reached", () => {
        const service = createService(() => 0);
        const tokens: string[] = [];

        for (let index = 0; index < MAX_ACTIVE_SESSIONS; index += 1) {
            tokens.push(acceptedToken(service.login(PASSWORD, CLIENT)));
        }

        const oldest = tokens[0];
        if (oldest === undefined) {
            throw new Error("Expected at least one issued session.");
        }
        expect(service.isSessionValid(oldest)).toBe(true);

        const newest = acceptedToken(service.login(PASSWORD, CLIENT));

        expect(service.isSessionValid(oldest)).toBe(false);
        expect(service.isSessionValid(newest)).toBe(true);
    });

    it("rejects unusable options", () => {
        expect(() => new AuthService({ kind: "password", password: "" })).toThrow(RangeError);
        expect(() => new AuthService({ kind: "password", password: PASSWORD, sessionTtlMs: 999 })).toThrow(RangeError);
        expect(() => new AuthService({ kind: "password", maxFailures: 0, password: PASSWORD })).toThrow(RangeError);
        expect(() => new AuthService({ kind: "password", password: PASSWORD, rateWindowMs: 0 })).toThrow(RangeError);
    });

    it("generates distinct URL-safe passwords", () => {
        const first = generatePassword();
        const second = generatePassword();

        expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(first).not.toBe(second);
    });
});
