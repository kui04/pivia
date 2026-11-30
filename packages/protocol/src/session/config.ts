import type { RpcResponse } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

import {
    type SessionModelInfo,
    SessionModelInfoSchema,
    type SessionThinkingLevel,
    SessionThinkingLevelSchema,
} from "./state.ts";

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

/**
 * Kind of one invocable slash command, derived from the SDK RPC command.
 *
 * TODO(commands): Pi's TUI also offers built-ins that `prompt` cannot run. Those with no
 * counterpart here are `export`, `import`, `share`, `login`, `logout`, `trust`, `reload`,
 * `scoped-models`, `quit`, `bug`, `copy`, `changelog`, `hotkeys`, and `settings`; `model`,
 * `thinking`, `compact`, and `name` map to session commands, `new`, `resume`, `fork`, and `clone` to
 * the socket and branch endpoints, and `session` to the snapshot. A built-in joins this list only
 * together with the protocol operation that executes it.
 */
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
        // TODO(mcp): add `mcpServers` once the SDK can list the servers of `mcp.json`; the merged
        // list lives inside the built-in MCP extension, and `ExtensionRunner` exposes only the
        // servers that extensions register.
        models: Type.Array(SessionModelOptionSchema),
        skills: Type.Array(SessionSkillSchema),
        slashCommands: Type.Array(SessionSlashCommandSchema),
    },
    { additionalProperties: false },
);

/** Everything the attached runtime offers to a client. */
export type SessionConfig = Static<typeof SessionConfigSchema>;
