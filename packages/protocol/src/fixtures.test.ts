import type { TSchema } from "typebox";

import { readFileSync } from "node:fs";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import {
    AuthLoginRequestSchema,
    AuthLoginResponseSchema,
    AuthLogoutResponseSchema,
    AuthStatusResponseSchema,
    CatalogStreamMessageSchema,
    DirectoryListQuerySchema,
    DirectoryListResponseSchema,
    HealthResponseSchema,
    HttpErrorResponseSchema,
    SessionBranchRequestSchema,
    SessionBranchResponseSchema,
    SessionCommandResponseSchema,
    SessionCommandSchema,
    SessionPathParamsSchema,
    SessionTranscriptQuerySchema,
    SessionTranscriptSchema,
    SessionUiResponseSchema,
    WsClientMessageSchema,
    WsServerMessageSchema,
} from "./index.ts";

interface FixtureFile {
    readonly file: string;
    readonly schemas: Readonly<Record<string, TSchema>>;
}

interface FixtureSamples {
    readonly invalid: readonly unknown[];
    readonly valid: readonly unknown[];
}

const FILES: readonly FixtureFile[] = [
    {
        file: "http.json",
        schemas: {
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
            SessionPathParams: SessionPathParamsSchema,
            SessionTranscript: SessionTranscriptSchema,
            SessionTranscriptQuery: SessionTranscriptQuerySchema,
        },
    },
    {
        file: "ws-client.json",
        schemas: {
            SessionCommand: SessionCommandSchema,
            SessionUiResponse: SessionUiResponseSchema,
            WsClientMessage: WsClientMessageSchema,
        },
    },
    {
        file: "ws-server.json",
        schemas: {
            CatalogStreamMessage: CatalogStreamMessageSchema,
            SessionCommandResponse: SessionCommandResponseSchema,
            WsServerMessage: WsServerMessageSchema,
        },
    },
];

function loadFixtureFile(file: string): Record<string, FixtureSamples> {
    return JSON.parse(readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8")) as Record<
        string,
        FixtureSamples
    >;
}

describe("golden fixtures", () => {
    for (const { file, schemas } of FILES) {
        describe(file, () => {
            const fixtures = loadFixtureFile(file);

            it("covers every schema", () => {
                expect(Object.keys(fixtures).sort()).toEqual(Object.keys(schemas).sort());
            });

            for (const [name, schema] of Object.entries(schemas)) {
                const samples = fixtures[name];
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
    }
});
