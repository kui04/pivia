/**
 * Long Animation Frame timing fields exposed by Chromium but not yet declared in TypeScript's DOM
 * library. See https://w3c.github.io/long-animation-frames/.
 */
export interface LoafScriptTiming extends PerformanceEntry {
    readonly forcedStyleAndLayoutDuration: number;
    readonly invoker: string;
    readonly sourceFunctionName: string;
    readonly sourceURL: string;
}

/** One Long Animation Frame and the scripts that ran inside it. */
export interface LoafTiming extends PerformanceEntry {
    readonly blockingDuration: number;
    readonly renderStart: number;
    readonly scripts: readonly LoafScriptTiming[];
    readonly styleAndLayoutStart: number;
}

/**
 * Whether the page opted into Long Animation Frame diagnostics with `?perf=loaf`.
 *
 * The switch is off by default. The production build can enable it without a rebuild, and the
 * observer is not installed unless this returns true.
 */
export function isLoafDiagnosticsRequested(search: string): boolean {
    return new URLSearchParams(search).get("perf") === "loaf";
}

/** Narrow a generic performance entry to a Long Animation Frame timing. */
export function isLoafTiming(entry: PerformanceEntry): entry is LoafTiming {
    return entry.entryType === "long-animation-frame";
}
