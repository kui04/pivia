import type { Static } from "typebox";

import { Value } from "typebox/value";
import { describe, expect, expectTypeOf, it } from "vitest";

import type { SessionSlashCommandSourceSchema } from "./config.ts";

import { SessionConfigSchema, type SessionSlashCommandSource } from "./config.ts";

type SlashCommandSourceFromSchema = Static<typeof SessionSlashCommandSourceSchema>;

const CONFIG = {
    models: [
        {
            model: { contextWindow: 200000, id: "m1", name: "Model", provider: "p", reasoning: true },
            thinkingLevels: ["off", "low", "high"],
        },
    ],
    skills: [{ description: "Fix tests", name: "fix-tests" }],
    slashCommands: [
        { description: "Fix tests", name: "fix-tests", source: "prompt" },
        { description: "Fix tests", name: "skill:fix-tests", source: "skill" },
    ],
};

describe("session config protocol", () => {
    it("keeps the slash command source tied to the SDK RPC answer", () => {
        expectTypeOf<SlashCommandSourceFromSchema>().toExtend<SessionSlashCommandSource>();
        expectTypeOf<SessionSlashCommandSource>().toExtend<SlashCommandSourceFromSchema>();
    });

    it("accepts a full config payload", () => {
        expect(Value.Check(SessionConfigSchema, CONFIG)).toBe(true);
    });

    it("rejects an unknown level and an unknown field", () => {
        expect(
            Value.Check(SessionConfigSchema, {
                ...CONFIG,
                models: [{ ...CONFIG.models[0], thinkingLevels: ["ultra"] }],
            }),
        ).toBe(false);
        expect(Value.Check(SessionConfigSchema, { ...CONFIG, extra: 1 })).toBe(false);
    });

    it("rejects MCP servers while the SDK cannot list them", () => {
        expect(Value.Check(SessionConfigSchema, { ...CONFIG, mcpServers: [] })).toBe(false);
    });
});
