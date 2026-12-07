import { useCallback, useEffect, useRef, useState } from "react";

import { Clipboard } from "@/shared/utils";

/** How long the copy control keeps its success or failure state. */
const COPY_FEEDBACK_MS = 2000;

/** State returned by {@link useCopyFeedback}. */
export interface CopyFeedback {
    readonly copy: (text: string) => void;
    readonly status: CopyFeedbackStatus;
}

/** Copy control state after the last attempt. */
export type CopyFeedbackStatus = "copied" | "failed" | "idle";

/** Accessible announcement matching a {@link CopyFeedbackStatus}. */
export function copyFeedbackText(status: CopyFeedbackStatus): string {
    switch (status) {
        case "copied":
            return "Copied";
        case "failed":
            return "Copy failed";
        case "idle":
            return "";
    }
}

/**
 * Drive one copy control with timed visual and live-region feedback.
 *
 * Ignores empty payloads and guards against unmounted state updates.
 */
export function useCopyFeedback(onCopied?: (text: string) => void): CopyFeedback {
    const [feedback, setFeedback] = useState<{ readonly pulse: number; readonly status: CopyFeedbackStatus }>({
        pulse: 0,
        status: "idle",
    });
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (feedback.status === "idle") {
            return;
        }
        const timer = window.setTimeout(
            () => setFeedback((value) => ({ pulse: value.pulse, status: "idle" })),
            COPY_FEEDBACK_MS,
        );
        return () => window.clearTimeout(timer);
    }, [feedback.status, feedback.pulse]);

    const copy = useCallback(
        (text: string): void => {
            if (text.length === 0) {
                return;
            }
            void Clipboard.copy(text).then(
                () => {
                    if (!mountedRef.current) {
                        return;
                    }
                    setFeedback((value) => ({ pulse: value.pulse + 1, status: "copied" }));
                    onCopied?.(text);
                },
                () => {
                    if (!mountedRef.current) {
                        return;
                    }
                    setFeedback((value) => ({ pulse: value.pulse + 1, status: "failed" }));
                },
            );
        },
        [onCopied],
    );

    return { copy, status: feedback.status };
}
