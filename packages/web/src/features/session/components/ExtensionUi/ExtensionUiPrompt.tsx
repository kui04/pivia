import type { SessionUiDialogRequest, SessionUiResponse } from "@pivia/protocol";

import { type ReactElement, useState } from "react";

import { useNow } from "@/shared/hooks";

import { remainingSeconds } from "./countdown";
import { ExtensionUiDialog } from "./ExtensionUiDialog";

/** Props of the countdown wrapper around {@link ExtensionUiDialog}. */
export interface ExtensionUiPromptProps {
    /** Sending failure to show without closing the dialog. */
    readonly error: null | string;
    readonly onMinimize: () => void;
    readonly onReply: (reply: SessionUiResponse) => void;
    /** Whether the modal portal is visible; keep mounted while pending so the countdown persists. */
    readonly open: boolean;
    /** True after this client sent an answer or while the connection is not open. */
    readonly pending: boolean;
    /** Oldest pending dialog of one session. Mount with `key={request.id}` so the countdown restarts. */
    readonly request: SessionUiDialogRequest;
}

/**
 * Counts down one extension dialog's own timeout.
 *
 * The receipt time is captured when this component mounts, which is when the request first becomes
 * the head of the queue. Keeping it mounted with `open={false}` preserves the countdown and draft
 * across minimize or focus changes. The server owns the real timer and closes the dialog with
 * `ui_resolved`.
 */
export function ExtensionUiPrompt({
    error,
    onMinimize,
    onReply,
    open,
    pending,
    request,
}: ExtensionUiPromptProps): ReactElement {
    const timeoutMs = "timeout" in request ? request.timeout : undefined;
    const hasCountdown = timeoutMs !== undefined && timeoutMs > 0;
    const [startedAtMs] = useState(() => Date.now());
    const nowMs = useNow(open && hasCountdown ? 1_000 : null);
    const seconds = open && hasCountdown ? remainingSeconds(timeoutMs, startedAtMs, nowMs) : null;

    return (
        <ExtensionUiDialog
            error={error}
            onMinimize={onMinimize}
            onReply={onReply}
            open={open}
            pending={pending}
            remainingSeconds={seconds}
            request={request}
        />
    );
}
