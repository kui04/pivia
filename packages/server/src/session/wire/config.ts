import type { Api, Model } from "@earendil-works/pi-ai";
import type { PromptTemplate, ResolvedCommand, Skill } from "@earendil-works/pi-coding-agent";
import type { SessionConfig, SessionModelOption, SessionSkill, SessionSlashCommand } from "@pivia/protocol";

import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";

import { toSessionModelInfo } from "./state.ts";

/** Everything {@link toSessionConfig} reads from an open session. */
export interface SessionConfigInput {
    /** Commands extensions registered through `pi.registerCommand`. */
    readonly extensionCommands: readonly ResolvedCommand[];
    /** Models the runtime has credentials for, as its model runtime reports them. */
    readonly models: readonly Model<Api>[];
    /** Prompt templates loaded from files. */
    readonly promptTemplates: readonly PromptTemplate[];
    readonly skills: readonly Skill[];
}

/**
 * Project the choices of one runtime onto the wire.
 *
 * Commands keep the order Pi's own `get_commands` answer uses: extension commands, prompt
 * templates, then skills under their `skill:<name>` invocation name. A skill appears twice on
 * purpose: in `slashCommands` for the composer, and in `skills` because the name of a command
 * carries a prefix while the skill itself does not.
 *
 * A model's thinking levels come from the SDK, so a model that needs an explicit
 * `thinkingLevelMap` entry for `xhigh` or `max` does not advertise them.
 */
export function toSessionConfig(input: SessionConfigInput): SessionConfig {
    const models: SessionModelOption[] = input.models.map((model) => ({
        model: toSessionModelInfo(model),
        thinkingLevels: getSupportedThinkingLevels(model),
    }));

    const slashCommands: SessionSlashCommand[] = [
        ...input.extensionCommands.map((command) => ({
            ...(command.description === undefined ? {} : { description: command.description }),
            name: command.invocationName,
            source: "extension" as const,
        })),
        ...input.promptTemplates.map((template) => ({
            description: template.description,
            name: template.name,
            source: "prompt" as const,
        })),
        ...input.skills.map((skill) => ({
            description: skill.description,
            name: `skill:${skill.name}`,
            source: "skill" as const,
        })),
    ];

    const skills: SessionSkill[] = input.skills.map((skill) => ({
        description: skill.description,
        name: skill.name,
    }));

    return { models, skills, slashCommands };
}
