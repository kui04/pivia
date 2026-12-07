import { type ConsolaInstance, createConsola, LogLevels } from "consola/browser";

/**
 * Shared browser logger.
 *
 * The default consola level hides `debug` output, so development runs at the debug level.
 * The production build keeps informational output and above.
 */
export const Logger: ConsolaInstance = createConsola({
    level: import.meta.env.DEV ? LogLevels.debug : LogLevels.info,
});

/** Consola logger that a caller can replace, for example in a test. */
export type Logger = ConsolaInstance;
