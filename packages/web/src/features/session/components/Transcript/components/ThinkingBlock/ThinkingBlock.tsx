import { Markdown } from "@components";
import { memo, type ReactElement } from "react";

import type { TranscriptThinkingStep } from "../../../../model";

import { CollapsibleBlock } from "../CollapsibleBlock";
import styles from "./ThinkingBlock.module.css";

/** Props of {@link ThinkingBlock}. */
export interface ThinkingBlockProps {
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly open?: boolean | undefined;
    readonly step: TranscriptThinkingStep;
}

/**
 * Collapsible container for one model reasoning block (expanded by default).
 */
function ThinkingBlockInner({
    className,
    defaultOpen = true,
    onOpenChange,
    onOpenLink,
    open,
    step,
}: ThinkingBlockProps): ReactElement {
    const hasContent = step.thinking.trim().length > 0;

    return (
        <CollapsibleBlock
            className={className}
            defaultOpen={defaultOpen}
            indicator={{ kind: "thinking", status: step.streaming ? "loading" : "done" }}
            label={step.streaming ? "Thinking..." : "Thoughts"}
            onOpenChange={onOpenChange}
            open={open}
            scrollLabel="Thinking details"
            streaming={step.streaming}
        >
            {hasContent ? (
                <>
                    <Markdown content={step.thinking} onOpenLink={onOpenLink} streaming={step.streaming} />
                    {step.redacted ? <p className={styles.placeholder}>Additional reasoning was redacted.</p> : null}
                </>
            ) : (
                <p className={styles.placeholder}>
                    {step.redacted ? "Reasoning was redacted by the provider." : "Thinking..."}
                </p>
            )}
        </CollapsibleBlock>
    );
}

/** Memoized model reasoning block. */
export const ThinkingBlock = memo(ThinkingBlockInner);
