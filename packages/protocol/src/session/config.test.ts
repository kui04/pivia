import type { McpServerConfig } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";

import { Value } from "typebox/value";
import { describe, expect, expectTypeOf, it } from "vitest";

import type { SessionMcpTransportSchema, SessionSlashCommandSourceSchema } from "./config.ts";

import { SessionConfigSchema, type SessionMcpTransport, type SessionSlashCommandSource } from "./config.ts";

type McpTransportFromSchema = Static<typeof SessionMcpTransportSchema>;
type SlashCommandSourceFromSchema = Static<typeof SessionSlashCommandSourceSchema>;

const CONFIG = {
    mcpServers: [{ description: "Files", name: "filesystem", transport: "stdio" }],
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
    it("keeps the MCP transport tied to the SDK config", () => {
        expectTypeOf<McpTransportFromSchema>().toExtend<SessionMcpTransport>();
        expectTypeOf<SessionMcpTransport>().toExtend<McpTransportFromSchema>();
        expectTypeOf<SessionMcpTransport>().toExtend<NonNullable<McpServerConfig["type"]>>();
    });

    it("keeps the slash command source tied to the SDK RPC answer", () => {
        expectTypeOf<SlashCommandSourceFromSchema>().toExtend<SessionSlashCommandSource>();
        expectTypeOf<SessionSlashCommandSource>().toExtend<SlashCommandSourceFromSchema>();
    });

    it("accepts a full config payload", () => {
        expect(Value.Check(SessionConfigSchema, CONFIG)).toBe(true);
    });

    it("rejects an unknown transport, an unknown level, and an unknown field", () => {
        expect(Value.Check(SessionConfigSchema, { ...CONFIG, mcpServers: [{ name: "x", transport: "sse" }] })).toBe(
            false,
        );
        expect(
            Value.Check(SessionConfigSchema, {
                ...CONFIG,
                models: [{ ...CONFIG.models[0], thinkingLevels: ["ultra"] }],
            }),
        ).toBe(false);
        expect(Value.Check(SessionConfigSchema, { ...CONFIG, extra: 1 })).toBe(false);
    });
});
