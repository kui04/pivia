import { type Command, CommanderError } from "commander";
import { describe, expect, it, vi } from "vitest";

import type { ServeOptions } from "./options.ts";

import { createProgram } from "./index.ts";

interface TestProgram {
    readonly output: string[];
    readonly program: Command;
    readonly serve: ReturnType<typeof vi.fn<(options: ServeOptions) => Promise<void>>>;
}

/** Parse `argv` and return the exit commander requested instead of letting it end the test run. */
async function commanderExit(program: Command, argv: string[]): Promise<CommanderError> {
    try {
        await program.parseAsync(argv, { from: "user" });
    } catch (error) {
        if (error instanceof CommanderError) {
            return error;
        }
        throw error;
    }
    throw new Error("Expected commander to exit before the parse resolved.");
}

/**
 * Build the command with an injected `serve` and captured output.
 *
 * `exitOverride` and `configureOutput` are applied to the root and to every subcommand: a child
 * copies both settings when it is created, so configuring only the root would leave `serve --help`
 * writing to the real streams.
 */
function createTestProgram(): TestProgram {
    const output: string[] = [];
    const serve = vi.fn<(options: ServeOptions) => Promise<void>>(() => Promise.resolve());
    const program = createProgram({ serve, version: "9.9.9" });

    for (const command of [program, ...program.commands]) {
        command.exitOverride();
        command.configureOutput({
            writeErr: (text) => output.push(text),
            writeOut: (text) => output.push(text),
        });
    }

    return { output, program, serve };
}

describe("createProgram", () => {
    it("prints the version", async () => {
        const { output, program } = createTestProgram();

        const exit = await commanderExit(program, ["--version"]);

        expect(exit.exitCode).toBe(0);
        expect(output.join("")).toContain("9.9.9");
    });

    it("serves with the defaults when no command is given", async () => {
        const { program, serve } = createTestProgram();

        await program.parseAsync([], { from: "user" });

        expect(serve).toHaveBeenCalledWith({
            auth: { kind: "generated" },
            host: "127.0.0.1",
            logLevel: "info",
            port: 3141,
        });
    });

    it("passes parsed flags to the serve action", async () => {
        const { program, serve } = createTestProgram();

        await program.parseAsync(["serve", "-H", "0.0.0.0", "-p", "4321", "--no-auth", "-l", "debug"], {
            from: "user",
        });

        expect(serve).toHaveBeenCalledWith({
            auth: { kind: "disabled" },
            host: "0.0.0.0",
            logLevel: "debug",
            port: 4321,
        });
    });

    it("documents the serve flags in its help", async () => {
        const { output, program } = createTestProgram();

        const exit = await commanderExit(program, ["serve", "--help"]);

        expect(exit.exitCode).toBe(0);
        const help = output.join("");
        expect(help).toContain("--no-auth");
        expect(help).toContain("--log-level");
        expect(help).toContain("--port");
    });

    it("passes an unusable port through for the socket layer to reject", async () => {
        const { program, serve } = createTestProgram();

        await program.parseAsync(["serve", "--port", "not-a-port"], { from: "user" });

        // Node rejects the bind with ERR_SOCKET_BAD_PORT, which names the accepted range.
        expect(serve).toHaveBeenCalledWith(expect.objectContaining({ port: Number.NaN }));
    });

    it("rejects an unknown log level with the accepted ones", async () => {
        const { program, serve } = createTestProgram();

        const exit = await commanderExit(program, ["serve", "--log-level", "loud"]);

        expect(exit.exitCode).toBe(1);
        expect(exit.message).toContain("Allowed choices are trace, debug, info, warn, error, fatal, silent");
        expect(serve).not.toHaveBeenCalled();
    });

    it("rejects a blank host address", async () => {
        const { program, serve } = createTestProgram();

        const exit = await commanderExit(program, ["serve", "--host", "   "]);

        expect(exit.exitCode).toBe(1);
        expect(exit.message).toContain("Host address must not be empty");
        expect(serve).not.toHaveBeenCalled();
    });

    it("rejects an unknown command", async () => {
        const { program, serve } = createTestProgram();

        const exit = await commanderExit(program, ["start"]);

        expect(exit.exitCode).toBe(1);
        expect(serve).not.toHaveBeenCalled();
    });
});
