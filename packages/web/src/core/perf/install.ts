import { Logger } from "@/core/logger";

import { isLoafDiagnosticsRequested, isLoafTiming, type LoafTiming } from "./loaf";

/** Entries kept for the retest harness; old frames are dropped first. */
const MAX_LOAF_SAMPLES = 200;

/** Scripts kept per frame, enough to name the dominant source. */
const MAX_SCRIPTS_PER_SAMPLE = 3;

/** One Long Animation Frame reduced to the fields the report needs. */
interface LoafSample {
    readonly blockingDuration: number;
    readonly duration: number;
    readonly renderStart: number;
    readonly scripts: readonly LoafScriptSample[];
    readonly startTime: number;
    readonly styleAndLayoutStart: number;
}

/** One script attributed to a Long Animation Frame, reduced to the fields the report needs. */
interface LoafScriptSample {
    readonly duration: number;
    readonly forcedStyleAndLayoutDuration: number;
    readonly invoker: string;
    readonly sourceFunctionName: string;
    readonly sourceURL: string;
}

declare global {
    interface Window {
        /** Samples collected by `?perf=loaf`; undefined unless the switch is enabled. */
        __piviaPerf?: {
            readonly loaf: readonly LoafSample[];
            readonly observer: PerformanceObserver;
        };
    }
}

/**
 * Install Long Animation Frame diagnostics when the page uses `?perf=loaf`.
 *
 * The observer is inert without the query flag. Samples stay in a bounded array on
 * `window.__piviaPerf.loaf` for the retest harness, and each frame logs one compact line.
 */
export function installLoafDiagnostics(): void {
    if (!isLoafDiagnosticsRequested(window.location.search)) {
        return;
    }

    if (!PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
        Logger.debug("Long Animation Frame diagnostics are not supported");
        return;
    }

    const samples: LoafSample[] = [];
    const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            if (!isLoafTiming(entry)) {
                continue;
            }
            const sample = summarizeLoafTiming(entry);
            samples.push(sample);
            if (samples.length > MAX_LOAF_SAMPLES) {
                samples.shift();
            }
            const heaviest = sample.scripts[0];
            const source =
                heaviest === undefined
                    ? ""
                    : `, ${heaviest.sourceFunctionName || heaviest.invoker} @ ${heaviest.sourceURL}`;
            Logger.info(
                `[perf] LoAF ${sample.duration.toFixed(0)}ms, blocking ${sample.blockingDuration.toFixed(0)}ms${source}`,
            );
        }
    });
    observer.observe({ buffered: true, type: "long-animation-frame" });
    window.__piviaPerf = { loaf: samples, observer };
    Logger.debug("Long Animation Frame diagnostics installed");
}

/** Reduce one LoAF entry to its timing and heaviest scripts. */
function summarizeLoafTiming(entry: LoafTiming): LoafSample {
    const scripts = [...entry.scripts]
        .sort((left, right) => right.duration - left.duration)
        .slice(0, MAX_SCRIPTS_PER_SAMPLE)
        .map((script) => ({
            duration: script.duration,
            forcedStyleAndLayoutDuration: script.forcedStyleAndLayoutDuration,
            invoker: script.invoker,
            sourceFunctionName: script.sourceFunctionName,
            sourceURL: script.sourceURL,
        }));

    return {
        blockingDuration: entry.blockingDuration,
        duration: entry.duration,
        renderStart: entry.renderStart,
        scripts,
        startTime: entry.startTime,
        styleAndLayoutStart: entry.styleAndLayoutStart,
    };
}
