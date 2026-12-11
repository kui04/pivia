import type { TSchema } from "typebox";

import { readFileSync } from "node:fs";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import {
    AuthLoginRequestSchema,
    AuthLoginResponseSchema,
    AuthLogoutResponseSchema,
    AuthStatusResponseSchema,
    DirectoryListQuerySchema,
    DirectoryListResponseSchema,
    HealthResponseSchema,
    HttpErrorResponseSchema,
    SessionBranchRequestSchema,
    SessionBranchResponseSchema,
} from "./index.ts";

interface FixtureSamples {
    readonly invalid: readonly unknown[];
    readonly valid: readonly unknown[];
}

const FIXTURES = JSON.parse(readFileSync(new URL("../fixtures/http.json", import.meta.url), "utf8")) as Record<
    string,
    FixtureSamples
>;

const SCHEMAS = {
    AuthLoginRequest: AuthLoginRequestSchema,
    AuthLoginResponse: AuthLoginResponseSchema,
    AuthLogoutResponse: AuthLogoutResponseSchema,
    AuthStatusResponse: AuthStatusResponseSchema,
    DirectoryListQuery: DirectoryListQuerySchema,
    DirectoryListResponse: DirectoryListResponseSchema,
    HealthResponse: HealthResponseSchema,
    HttpErrorResponse: HttpErrorResponseSchema,
    SessionBranchRequest: SessionBranchRequestSchema,
    SessionBranchResponse: SessionBranchResponseSchema,
} satisfies Record<string, TSchema>;

describe("http golden fixtures", () => {
    it("covers every schema", () => {
        expect(Object.keys(FIXTURES).sort()).toEqual(Object.keys(SCHEMAS).sort());
    });

    for (const [name, schema] of Object.entries(SCHEMAS)) {
        const samples = FIXTURES[name];
        if (samples === undefined) {
            throw new Error(`Missing fixtures for ${name}.`);
        }

        it(`${name} accepts every valid sample`, () => {
            for (const sample of samples.valid) {
                expect(Value.Check(schema, sample), JSON.stringify(sample)).toBe(true);
            }
        });

        it(`${name} rejects every invalid sample`, () => {
            for (const sample of samples.invalid) {
                expect(Value.Check(schema, sample), JSON.stringify(sample)).toBe(false);
            }
        });
    }
});
