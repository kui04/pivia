import type { ReactElement } from "react";

import { Button } from "@components";

import { cn } from "@/shared/utils";

import type { QueuedEntry, QueueKind } from "./queue";

import bubbleStyles from "../UserMessage/Bubble.module.css";
import styles from "./TranscriptQueue.module.css";

/** Props of {@link TranscriptQueue}. */
export interface TranscriptQueueProps {
    readonly className?: string | undefined;
    readonly clearing?: boolean | undefined;
    readonly entries: readonly QueuedEntry[];
    readonly onClearQueue?: (() => void) | undefined;
}

interface QueueSection {
    readonly entries: readonly QueuedEntry[];
    readonly kind: QueueKind;
    readonly label: string;
}

/** Read-only grouped list of queued steering and follow-up prompts at the end of the transcript. */
export function TranscriptQueue({
    className,
    clearing = false,
    entries,
    onClearQueue,
}: TranscriptQueueProps): null | ReactElement {
    if (entries.length === 0) {
        return null;
    }

    return (
        <div aria-label="Queued messages" className={cn(styles.root, className)} role="group">
            {groupSections(entries).map((section) => (
                <ul aria-label={section.label} className={styles.list} key={section.kind}>
                    {section.entries.map((entry, index) => (
                        <li className={styles.item} key={`${section.kind}-${index}`}>
                            <div className={cn(bubbleStyles.bubble, styles.queued)}>{entry.text}</div>
                            {index === section.entries.length - 1 ? (
                                <span aria-hidden="true" className={styles.badge}>
                                    {section.label}
                                </span>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ))}
            {onClearQueue === undefined ? null : (
                <div className={styles.actions}>
                    <Button
                        className={styles.clearButton}
                        disabled={clearing}
                        onClick={onClearQueue}
                        radius="full"
                        size="md"
                        type="button"
                        variant="secondary"
                    >
                        {clearing ? "Clearing queue..." : "Clear queue"}
                    </Button>
                </div>
            )}
        </div>
    );
}

function groupSections(entries: readonly QueuedEntry[]): readonly QueueSection[] {
    const sections: { entries: QueuedEntry[]; kind: QueueKind; label: string }[] = [];
    for (const entry of entries) {
        const last = sections.at(-1);
        if (last !== undefined && last.kind === entry.kind) {
            last.entries.push(entry);
            continue;
        }
        sections.push({ entries: [entry], kind: entry.kind, label: entry.label });
    }
    return sections;
}
