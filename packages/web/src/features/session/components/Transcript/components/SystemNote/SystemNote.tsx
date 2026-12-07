import { Markdown } from "@components";
import { Archive } from "lucide-react";
import { memo, type ReactElement } from "react";

import { cn } from "@/shared/utils";

import { formatSystemNoteMeta, type TranscriptNoteItem } from "../../../../store";
import { CollapsibleBlock } from "../CollapsibleBlock";
import styles from "./SystemNote.module.css";

/** Props of {@link SystemNote}. */
export interface SystemNoteProps {
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly item: TranscriptNoteItem;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly open?: boolean | undefined;
}

function SystemNoteInner({
    className,
    defaultOpen = false,
    item,
    onOpenChange,
    onOpenLink,
    open,
}: SystemNoteProps): ReactElement {
    const meta = formatSystemNoteMeta(item);

    return (
        <div className={cn(styles.root, className)}>
            <CollapsibleBlock
                defaultOpen={defaultOpen}
                icon={Archive}
                label={item.title}
                onOpenChange={onOpenChange}
                open={open}
                scrollLabel={`${item.title} details`}
            >
                <Markdown content={item.text} onOpenLink={onOpenLink} />
            </CollapsibleBlock>
            {meta !== null ? <p className={styles.meta}>{meta}</p> : null}
        </div>
    );
}

/** Memoized compaction or branch-summary note (collapsed by default). */
export const SystemNote = memo(SystemNoteInner);
