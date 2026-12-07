import type { ReactElement } from "react";

import { IconButton, VisuallyHidden } from "@components";
import { Check, Copy, WrapText, X } from "lucide-react";

import { type CopyFeedbackStatus, copyFeedbackText } from "@/shared/hooks";

/** Props of {@link OutputToolbar}. */
export interface OutputToolbarProps {
    readonly copyDisabled?: boolean | undefined;
    readonly copyLabel?: string | undefined;
    readonly copyStatus: CopyFeedbackStatus;
    readonly onCopy: () => void;
    readonly onToggleWrapped: () => void;
    readonly wrapped: boolean;
}

/** Shared wrap and copy action buttons for transcript output cards. */
export function OutputToolbar({
    copyDisabled = false,
    copyLabel = "Copy output",
    copyStatus,
    onCopy,
    onToggleWrapped,
    wrapped,
}: OutputToolbarProps): ReactElement {
    return (
        <>
            <IconButton aria-pressed={wrapped} label="Wrap lines" onClick={onToggleWrapped} type="button">
                <WrapText strokeWidth={1.75} />
            </IconButton>
            <IconButton disabled={copyDisabled} label={copyLabel} onClick={onCopy} type="button">
                {copyStatus === "copied" ? (
                    <Check strokeWidth={1.75} />
                ) : copyStatus === "failed" ? (
                    <X strokeWidth={1.75} />
                ) : (
                    <Copy strokeWidth={1.75} />
                )}
            </IconButton>
            <VisuallyHidden role="status">{copyFeedbackText(copyStatus)}</VisuallyHidden>
        </>
    );
}
