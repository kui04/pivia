import type { McpServerConfig, RpcResponse } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

import {
    type SessionModelInfo,
    SessionModelInfoSchema,
    type SessionThinkingLevel,
    SessionThinkingLevelSchema,
} from "./state.ts";

/** Transport of one MCP server, derived from the SDK config discriminant. */
export type SessionMcpTransport = NonNullable<McpServerConfig["type"]>;

/** Transport of one MCP server. */
export const SessionMcpTransportSchema = Type.Union([Type.Literal("http"), Type.Literal("stdio")]);

/**
 * One MCP server available to the runtime.
 *
 * The wire shape carries no command, URL, headers, or credentials: those describe the host, not
 * what the client can choose.
 */
export const SessionMcpServerSchema = Type.Object(
    {
        /** What the server offers, when its config declares it. */
        description: Type.Optional(Type.String()),
        name: Type.String(),
        transport: SessionMcpTransportSchema,
    },
    { additionalProperties: false },
);

/** One MCP server available to the runtime. */
export type SessionMcpServer = Static<typeof SessionMcpServerSchema>;

/** One selectable model with the reasoning levels it supports. */
export const SessionModelOptionSchema = Type.Object(
    {
        model: SessionModelInfoSchema,
        /** Reasoning levels this model accepts, as `getSupportedThinkingLevels` reports them. */
        thinkingLevels: Type.Array(SessionThinkingLevelSchema),
    },
    { additionalProperties: false },
);

/** One selectable model with the reasoning levels it supports. */
export type SessionModelOption = {
    readonly model: SessionModelInfo;
    readonly thinkingLevels: SessionThinkingLevel[];
};

/** One skill available to the runtime. */
export const SessionSkillSchema = Type.Object(
    {
        description: Type.String(),
        name: Type.String(),
    },
    { additionalProperties: false },
);

/** One skill available to the runtime. */
export type SessionSkill = Static<typeof SessionSkillSchema>;

/** Kind of one invocable slash command, derived from the SDK RPC command. */
export type SessionSlashCommandSource = Extract<
    RpcResponse,
    { command: "get_commands" }
>["data"]["commands"][number]["source"];

/** Kind of one invocable slash command. */
export const SessionSlashCommandSourceSchema = Type.Union([
    Type.Literal("extension"),
    Type.Literal("prompt"),
    Type.Literal("skill"),
]);

/**
 * One invocable slash command.
 *
 * The set mirrors the SDK `get_commands` answer: extension commands, prompt templates, and skills.
 * A skill appears here under its `skill:<name>` invocation name and again in `skills`, because one
 * list is for the composer and the other describes the skill itself.
 */
export const SessionSlashCommandSchema = Type.Object(
    {
        description: Type.Optional(Type.String()),
        name: Type.String(),
        source: SessionSlashCommandSourceSchema,
    },
    { additionalProperties: false },
);

/** One invocable slash command. */
export type SessionSlashCommand = Static<typeof SessionSlashCommandSchema>;

/** Everything the attached runtime offers to a client. */
export const SessionConfigSchema = Type.Object(
    {
        mcpServers: Type.Array(SessionMcpServerSchema),
        models: Type.Array(SessionModelOptionSchema),
        skills: Type.Array(SessionSkillSchema),
        slashCommands: Type.Array(SessionSlashCommandSchema),
    },
    { additionalProperties: false },
);

/** Everything the attached runtime offers to a client. */
export type SessionConfig = Static<typeof SessionConfigSchema>;
