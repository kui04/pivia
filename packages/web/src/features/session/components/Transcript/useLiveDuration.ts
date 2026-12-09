import { useEffect, useState } from "react";

import type { TranscriptTiming } from "../../model";

interface Sample {
    readonly sampledAtMs: number;
    readonly startedAtMs: number;
}

/**
 * Drive a live elapsed timer for one transcript turn or tool invocation.
 *
 * Returns a static duration directly, or samples wall-clock elapsed time per interval while active.
 */
export function useLiveDuration(timing: TranscriptTiming, tickMs: number): null | number {
    const startedAtMs = timing.kind === "since" ? timing.startedAtMs : null;
    const [sample, setSample] = useState<null | Sample>(null);

    useEffect(() => {
        if (startedAtMs === null) {
            return;
        }

        let cancelled = false;
        const take = (): void => {
            if (!cancelled) {
                setSample({ sampledAtMs: Date.now(), startedAtMs });
            }
        };

        const frame = window.requestAnimationFrame(take);
        const timer = window.setInterval(take, tickMs);

        return () => {
            cancelled = true;
            window.cancelAnimationFrame(frame);
            window.clearInterval(timer);
        };
    }, [startedAtMs, tickMs]);

    if (timing.kind === "static") {
        return timing.durationMs;
    }
    if (sample === null || sample.startedAtMs !== startedAtMs) {
        return null;
    }
    return Math.max(0, sample.sampledAtMs - sample.startedAtMs);
}
