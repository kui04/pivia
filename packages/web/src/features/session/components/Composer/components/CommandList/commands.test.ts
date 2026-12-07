import { describe, expect, it } from "vitest";

import { commandRows, parseComposerSubmission, slashName } from "./commands";

describe("slash commands", () => {
    it("extracts slash prefix tokens and ranks bare skill commands alongside local commands", () => {
        expect(slashName("hello")).toBeNull();
        expect(slashName("  /compact now")).toBe("compact");
        expect(slashName("/")).toBe("");

        const rows = commandRows("ref", [
            { description: "Clean up code", id: "remote-skill:refactor", name: "skill:refactor" },
            { description: "Run review", id: "remote-review", name: "review" },
        ]);
        expect(rows.map((row) => row.name)).toEqual(["skill:refactor"]);
    });

    it("parses local commands, remote slash prompts, blocked commands, and empty inputs", () => {
        expect(parseComposerSubmission("   ", [], "prompt")).toEqual({ kind: "empty" });
        expect(parseComposerSubmission("/compact focus on tests", [], "prompt")).toEqual({
            args: "focus on tests",
            command: "compact",
            kind: "local_command",
        });
        expect(parseComposerSubmission("/skill:refactor src/", [], "steer", ["skill:refactor"])).toEqual({
            behavior: "steer",
            images: [],
            kind: "prompt",
            message: "/skill:refactor src/",
        });
        expect(parseComposerSubmission("/model sonnet", [], "prompt")).toMatchObject({
            kind: "blocked_command",
            name: "model",
        });
    });
});
