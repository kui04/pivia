#!/usr/bin/env node

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Command, Option } from "commander";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { buildApp } from "../app.ts";
import { AuthService, generatePassword } from "../auth/service.ts";
import { FileWatcher } from "../fs/watcher.ts";
import { resolveHostId } from "../host-id.ts";
import { createLogger, LOG_LEVELS } from "../logger.ts";
import { resolveSessionRoot } from "../session-root.ts";
import { SessionRegistry } from "../session/registry.ts";
import { SessionCatalog } from "../workspace/catalog.ts";
import {
    DEFAULT_HOST,
    DEFAULT_PORT,
    isLoopbackAddress,
    parseHost,
    type ServeFlags,
    type ServeOptions,
    toServeOptions,
} from "./options.ts";

/** Options for {@link createProgram}. */
export interface CreateProgramOptions {
    /** Start the server with validated options; tests inject a stub instead of binding a port. */
    readonly serve: (options: ServeOptions) => Promise<void>;
    /** Version reported by `--version` and by `GET /api/health`. */
    readonly version: string;
}

/**
 * Build the `pivia` command without parsing anything.
 *
 * Validation lives in the option definitions: commander rejects a bad port or an unknown log
 * level before the action runs, and reports it as a usage error (exit code 1) naming the flag.
 */
export function createProgram(options: CreateProgramOptions): Command {
    const program = new Command("pivia")
        .description("Self-hosted web UI for the Pi coding agent.")
        .version(options.version, "-V, --version");

    program
        .command("serve", { isDefault: true })
        .description("Run the HTTP and WebSocket server.")
        .addOption(new Option("-H, --host <addr>", "bind address").argParser(parseHost).default(DEFAULT_HOST))
        .addOption(
            // Commander does not coerce option values, so `Number` is the whole conversion.
            // Anything unusable becomes NaN, which `listen` rejects with ERR_SOCKET_BAD_PORT.
            new Option("-p, --port <port>", "listen port, 0 picks a free port").argParser(Number).default(DEFAULT_PORT),
        )
        .option("--no-auth", "serve without authentication on any bind address")
        .addOption(new Option("-l, --log-level <level>", "log level").choices(LOG_LEVELS).default("info"))
        .action(async (flags: ServeFlags): Promise<void> => {
            await options.serve(toServeOptions(flags));
        });

    return program;
}

/** Version from this package's manifest; `0.0.0` when the manifest is unreadable. */
export function readPackageVersion(): string {
    try {
        const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
        const parsed: unknown = JSON.parse(raw);
        if (
            typeof parsed === "object" &&
            parsed !== null &&
            "version" in parsed &&
            typeof parsed.version === "string"
        ) {
            return parsed.version;
        }
    } catch {
        // A packaged build without a readable manifest still has to start.
    }
    return "0.0.0";
}

/**
 * Start the server and close it on `SIGINT` or `SIGTERM`.
 *
 * A generated password is written straight to `stderr`, not through the logger, because a startup
 * log level of `silent`, `error`, or `fatal` must never hide the only way in.
 */
export async function runServer(options: ServeOptions): Promise<void> {
    const logger = createLogger({ level: options.logLevel });
    const password = options.auth.kind === "generated" ? generatePassword() : null;
    const auth = new AuthService(password === null ? { kind: "disabled" } : { kind: "password", password });

    if (password === null && !isLoopbackAddress(options.host)) {
        logger.warn({ host: options.host }, "authentication is disabled on a non-loopback address");
    }

    const sessionRoot = resolveSessionRoot(process.cwd());
    logger.info(
        { listDir: sessionRoot.listDir ?? null, watchDir: sessionRoot.watchDir },
        "resolved the session directory",
    );
    const hostId = resolveHostId(sessionRoot.watchDir, logger);
    const watcher = new FileWatcher({ logger });
    const catalog = new SessionCatalog({
        listDir: sessionRoot.listDir,
        logger,
        watch: { dir: sessionRoot.watchDir, watcher },
    });
    const registry = new SessionRegistry({
        agentDir: getAgentDir(),
        locate: (id) => catalog.locate(id),
        logger,
        publishFacts: (id, facts) => catalog.publishFacts(id, facts),
        rememberFile: (id, path) => catalog.remember(id, path),
        sessionDir: sessionRoot.listDir,
    });

    const app = buildApp({ auth, catalog, hostId, logger, registry, version: readPackageVersion(), watcher });

    let closing = false;
    const shutdown = (signal: NodeJS.Signals): void => {
        if (closing) {
            return;
        }
        closing = true;
        logger.info({ signal }, "shutting down");
        void app.close().then(
            () => {
                process.exitCode = 0;
            },
            (error: unknown) => {
                logger.error({ err: error }, "failed to close the server");
                process.exitCode = 1;
            },
        );
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);

    try {
        const address = await app.listen({ host: options.host, port: options.port });
        if (password !== null) {
            process.stderr.write(`pivia: login password: ${password}\n`);
        }
        logger.info({ address, auth: options.auth.kind }, "pivia server listening");
    } catch (error) {
        process.off("SIGINT", shutdown);
        process.off("SIGTERM", shutdown);
        logger.error({ err: error }, "failed to start the server");
        process.exitCode = 1;
    }
}

/** True when this module is the process entry point, even through a package-manager symlink. */
function isMainEntry(): boolean {
    const entry = process.argv[1];
    if (entry === undefined) {
        return false;
    }
    try {
        return realpathSync(entry) === fileURLToPath(import.meta.url);
    } catch {
        return false;
    }
}

if (isMainEntry()) {
    await createProgram({ serve: runServer, version: readPackageVersion() }).parseAsync(process.argv);
}
