import type { Api, Model } from "@earendil-works/pi-ai";
import type { PromptTemplate, ResolvedCommand, Skill } from "@earendil-works/pi-coding-agent";

import { SessionConfigSchema } from "@pivia/protocol";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import { toSessionConfig } from "./config.ts";

const SOURCE_INFO = {
    origin: "top-level",
    path: "/tmp/resource.md",
    scope: "user",
    source: "local",
} as const;

/** One extension command; `overrides` adds what a test needs. */
function command(overrides: Partial<ResolvedCommand> = {}): ResolvedCommand {
    return {
        handler: () => Promise.resolve(),
        invocationName: "review",
        name: "review",
        sourceInfo: SOURCE_INFO,
        ...overrides,
    };
}

/** One chat model; `overrides` picks the reasoning behaviour a test needs. */
function model(overrides: Partial<Model<Api>> = {}): Model<Api> {
    return {
        api: "anthropic-messages",
        baseUrl: "https://example.test",
        contextWindow: 200_000,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },
        id: "model-1",
        input: ["text"],
        maxTokens: 8_192,
        name: "Model One",
        provider: "test",
        reasoning: false,
        ...overrides,
    };
}

/** One skill; its invocation name is derived from `name`, so fixtures use a bare name. */
function skill(overrides: Partial<Skill> = {}): Skill {
    return {
        baseDir: "/tmp",
        description: "Fix failing tests",
        disableModelInvocation: false,
        filePath: "/tmp/fix-tests/SKILL.md",
        name: "fix-tests",
        sourceInfo: SOURCE_INFO,
        ...overrides,
    };
}

/** One prompt template; `description` is required by the SDK. */
function template(overrides: Partial<PromptTemplate> = {}): PromptTemplate {
    return {
        content: "Review this diff.",
        description: "Ask for a review",
        filePath: "/tmp/review.md",
        name: "review",
        sourceInfo: SOURCE_INFO,
        ...overrides,
    };
}

describe("toSessionConfig", () => {
    it("reports the thinking levels each model supports", () => {
        const config = toSessionConfig({
            extensionCommands: [],
            models: [model({ reasoning: true }), model({ id: "model-2", reasoning: false })],
            promptTemplates: [],
            skills: [],
        });

        expect(config.models.map((option) => option.thinkingLevels)).toEqual([
            // `xhigh` and `max` need an entry in `thinkingLevelMap` that this model does not carry.
            ["off", "minimal", "low", "medium", "high"],
            ["off"],
        ]);
    });

    it("lists commands in the order Pi reports them", () => {
        const config = toSessionConfig({
            extensionCommands: [command()],
            models: [],
            promptTemplates: [template()],
            skills: [skill()],
        });

        expect(config.slashCommands).toEqual([
            { name: "review", source: "extension" },
            { description: "Ask for a review", name: "review", source: "prompt" },
            { description: "Fix failing tests", name: "skill:fix-tests", source: "skill" },
        ]);
    });

    it("omits a description an extension command does not have", () => {
        const config = toSessionConfig({
            extensionCommands: [command()],
            models: [],
            promptTemplates: [],
            skills: [],
        });

        expect(config.slashCommands[0]).not.toHaveProperty("description");
    });

    it("describes a skill without its invocation prefix", () => {
        const config = toSessionConfig({
            extensionCommands: [],
            models: [],
            promptTemplates: [],
            skills: [skill()],
        });

        expect(config.skills).toEqual([{ description: "Fix failing tests", name: "fix-tests" }]);
    });

    it("produces a payload the wire schema accepts", () => {
        const config = toSessionConfig({
            extensionCommands: [command({ description: "Review a diff" })],
            models: [model({ reasoning: true })],
            promptTemplates: [template()],
            skills: [skill()],
        });

        expect(Value.Check(SessionConfigSchema, config)).toBe(true);
    });
});
