import { useEffect, useState } from "react";

const DEFAULT_TICK_MS = 30_000;

/**
 * Return the current epoch timestamp in milliseconds and refresh on a slow interval.
 *
 * Pass `null` to disable periodic ticks (for example in deterministic Storybook stories).
 */
export function useNow(tickMs: null | number = DEFAULT_TICK_MS): number {
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        if (tickMs === null) {
            return;
        }
        const timer = window.setInterval(() => {
            setNowMs(Date.now());
        }, tickMs);
        return () => {
            window.clearInterval(timer);
        };
    }, [tickMs]);

    return nowMs;
}
