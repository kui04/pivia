export type Log = {
    debug: (message: string, ...details: unknown[]) => void;
    error: (message: string, ...details: unknown[]) => void;
    info: (message: string, ...details: unknown[]) => void;
    trace: (message: string, ...details: unknown[]) => void;
    warn: (message: string, ...details: unknown[]) => void;
};

/** Console method names. */
export type LogLevel = "debug" | "error" | "info" | "trace" | "warn";

export type LogOptions = {
    /** Console-like destination. Defaults to the global console. */
    console?: Pick<Console, LogLevel>;
    /**
     * Lowest level that is written. Defaults to "debug" during development and
     * "info" in production, so production builds drop trace and debug records.
     */
    level?: LogLevel;
};

const LEVELS: readonly LogLevel[] = ["trace", "debug", "info", "warn", "error"];

const PREFIX = "[Pivia]";

/**
 * Creates a log facade over a console-like sink.
 *
 * Application code logs through this facade so one module owns the prefix, the level threshold
 * and the call site a future transport can replace. The sink and the level are injectable for
 * tests and non-browser hosts.
 */
export function createLog(options: LogOptions = {}): Log {
    const sink = options.console ?? globalThis.console;
    const minimumIndex = LEVELS.indexOf(options.level ?? defaultLevel());

    const write = (level: LogLevel, message: string, details: unknown[]): void => {
        if (LEVELS.indexOf(level) < minimumIndex) {
            return;
        }

        sink[level](`${PREFIX} ${message}`, ...details);
    };

    return {
        debug: (message, ...details) => {
            write("debug", message, details);
        },
        error: (message, ...details) => {
            write("error", message, details);
        },
        info: (message, ...details) => {
            write("info", message, details);
        },
        trace: (message, ...details) => {
            write("trace", message, details);
        },
        warn: (message, ...details) => {
            write("warn", message, details);
        },
    };
}

function defaultLevel(): LogLevel {
    return import.meta.env.PROD ? "info" : "debug";
}

/** The app-wide logger. Use this object wherever frontend code needs to log. */
export const Log: Log = createLog();
