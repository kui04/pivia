import { type DestinationStream, type Level, levels, type LevelWithSilent, type Logger, pino } from "pino";
import pretty from "pino-pretty";

/** Structured logger used across the server; this module is the only one that names Pino. */
export type { Logger };

/**
 * Log levels the CLI accepts.
 *
 * The list comes from pino's own runtime table plus `silent`, so a level the logger understands can
 * never drift from a hand-maintained array. `levels.values` is keyed by `Level`, which makes the
 * `Object.keys` cast sound.
 */
export const LOG_LEVELS: readonly LevelWithSilent[] = [...(Object.keys(levels.values) as Level[]), "silent"];

/** Options for {@link createLogger}. */
export interface CreateLoggerOptions {
    /** Output stream used when pretty printing is off; defaults to `stderr` (fd 2). */
    readonly destination?: DestinationStream | undefined;
    /** Minimum level emitted; defaults to `"info"`. */
    readonly level?: LevelWithSilent | undefined;
    /** Pretty-print for a human reader; defaults to whether `stderr` is a terminal. */
    readonly pretty?: boolean | undefined;
}

/** One level the logger accepts. */
export type { LevelWithSilent };

/**
 * Create the structured logger.
 *
 * Logs go to `stderr` so `stdout` stays free for a CLI that prints a URL or a status line, and so a
 * log line never lands inside a response body. Pretty output needs a terminal: a supervisor or a
 * pipe gets one JSON object per line instead, which is what a log collector reads.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
    const level = options.level ?? "info";
    const usePretty = options.pretty ?? process.stderr.isTTY;

    if (usePretty) {
        return pino({ level }, pretty({ colorize: true, destination: 2, translateTime: "SYS:HH:MM:ss" }));
    }

    return pino({ level }, options.destination ?? pino.destination(2));
}
