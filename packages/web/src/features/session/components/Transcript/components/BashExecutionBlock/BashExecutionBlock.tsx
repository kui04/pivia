import { Icon } from "@components";
import { Terminal } from "lucide-react";
import { memo, type ReactElement, useState } from "react";

import { useCopyFeedback } from "@/shared/hooks";
import { cn } from "@/shared/utils";

import type { TranscriptBashItem, TranscriptBashStatus } from "../../../../model";

import { useAutoScroll } from "../../useAutoScroll";
import { Notice } from "../Notice";
import { OutputScroller, OutputToolbar } from "../OutputCard";
import styles from "./BashExecutionBlock.module.css";

/** Props of {@link BashExecutionBlock}. */
export interface BashExecutionBlockProps {
    readonly className?: string | undefined;
    readonly defaultWrapped?: boolean | undefined;
    readonly item: TranscriptBashItem;
    readonly onCopy?: ((text: string) => void) | undefined;
}

function BashExecutionBlockInner({
    className,
    defaultWrapped = false,
    item,
    onCopy,
}: BashExecutionBlockProps): ReactElement {
    const [wrapped, setWrapped] = useState(defaultWrapped);
    const { copy, status: copyStatus } = useCopyFeedback(onCopy);
    const { fadeBottom, fadeTop, viewportRef } = useAutoScroll({ streaming: false });

    const statusText = formatStatus(item.status);
    const hasOutput = item.output.length > 0;
    const outputLabel = item.command.trim() !== "" ? `${item.command} output` : "Command output";

    const handleCopy = () => {
        copy(item.output);
    };

    return (
        <div
            className={cn(styles.root, className)}
            data-context={item.excludeFromContext ? "excluded" : undefined}
            data-fade-bottom={fadeBottom ? "true" : undefined}
            data-fade-top={fadeTop ? "true" : undefined}
            data-status={item.status.kind}
        >
            <div className={styles.header}>
                <Icon className={styles.icon} size="sm">
                    <Terminal strokeWidth={1.75} />
                </Icon>
                <code className={styles.command}>
                    {item.command}
                    {statusText !== "" ? <span className={styles.status}>{` · ${statusText}`}</span> : null}
                    {item.excludeFromContext ? <span className={styles.context}>{" · not in context"}</span> : null}
                </code>
                <div className={styles.meta}>
                    <OutputToolbar
                        copyDisabled={!hasOutput}
                        copyStatus={copyStatus}
                        onCopy={handleCopy}
                        onToggleWrapped={() => setWrapped((prev) => !prev)}
                        wrapped={wrapped}
                    />
                </div>
            </div>

            <OutputScroller
                fadeBottom={fadeBottom}
                fadeTop={fadeTop}
                label={outputLabel}
                placeholder="No output"
                text={item.output}
                viewportRef={viewportRef}
                wrapped={wrapped}
            />

            {item.truncation.kind === "truncated" ? (
                <Notice className={styles.notice}>
                    Output truncated.
                    {item.truncation.fullOutputPath !== null ? ` Full output: ${item.truncation.fullOutputPath}` : null}
                </Notice>
            ) : null}
        </div>
    );
}

function formatStatus(status: TranscriptBashStatus): string {
    switch (status.kind) {
        case "cancelled":
            return "cancelled";
        case "failed":
            return `exited ${status.exitCode}`;
        case "noExitCode":
            return "no exit code";
        case "succeeded":
            return "";
    }
}

/** Memoized user `!` command record card. */
export const BashExecutionBlock = memo(BashExecutionBlockInner);
