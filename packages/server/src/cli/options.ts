import { InvalidArgumentError } from "commander";

import type { LevelWithSilent } from "../logger.ts";

/** Default bind address: loopback only, so a fresh start is not reachable from the network. */
export const DEFAULT_HOST = "127.0.0.1";

/** Default listen port. `0` asks the operating system for a free port. */
export const DEFAULT_PORT = 3141;

/**
 * Authentication selected on the command line.
 *
 * The password is always generated at startup: this build has no password file and no password
 * environment variable, so the union has no variant that carries one.
 */
export type AuthChoice = { readonly kind: "disabled" } | { readonly kind: "generated" };

/** Flags of the `serve` command after commander parsed them. */
export interface ServeFlags {
    /** `false` when `--no-auth` was passed: commander exposes the negation of `--no-auth`. */
    readonly auth: boolean;
    readonly host: string;
    readonly logLevel: LevelWithSilent;
    readonly port: number;
}

/** Validated options of the `serve` command. */
export interface ServeOptions {
    readonly auth: AuthChoice;
    readonly host: string;
    readonly logLevel: LevelWithSilent;
    readonly port: number;
}

/** True when `host` names an interface only the local machine can reach. */
export function isLoopbackAddress(host: string): boolean {
    const normalized = host.trim().toLowerCase();
    return normalized === "localhost" || normalized === "::1" || normalized.startsWith("127.");
}

/**
 * Trim the bind address for commander.
 *
 * The address is otherwise passed through untouched: whether it resolves is the resolver's
 * question, and `listen` already reports `getaddrinfo ENOTFOUND <value>` for a bad one. Only a
 * blank address is rejected here, because `listen` reads an empty host as every interface, which
 * would silently expose a server the operator meant to keep local.
 *
 * @throws InvalidArgumentError when the address is blank.
 */
export function parseHost(value: string): string {
    const host = value.trim();
    if (host === "") {
        throw new InvalidArgumentError("Host address must not be empty.");
    }
    return host;
}

/** Map parsed flags onto the options the server starts with. */
export function toServeOptions(flags: ServeFlags): ServeOptions {
    return {
        auth: flags.auth ? { kind: "generated" } : { kind: "disabled" },
        host: flags.host,
        logLevel: flags.logLevel,
        port: flags.port,
    };
}
