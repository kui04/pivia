import { Markdown } from "@components";
import { Puzzle } from "lucide-react";
import { memo, type ReactElement } from "react";

import type { TranscriptCustomItem } from "../../../../store";

import { CollapsibleBlock } from "../CollapsibleBlock";
import { ImageAttachments } from "../ImageAttachments";
import styles from "./CustomMessageBlock.module.css";

/** Props of {@link CustomMessageBlock}. */
export interface CustomMessageBlockProps {
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly item: TranscriptCustomItem;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly open?: boolean | undefined;
}

function CustomMessageBlockInner({
    className,
    defaultOpen = false,
    item,
    onOpenChange,
    onOpenLink,
    open,
}: CustomMessageBlockProps): ReactElement {
    const label = `[${item.customType}]`;
    const hasText = item.text.trim().length > 0;

    return (
        <CollapsibleBlock
            className={className}
            defaultOpen={defaultOpen}
            icon={Puzzle}
            label={label}
            onOpenChange={onOpenChange}
            open={open}
            scrollLabel={`${item.customType} message details`}
            tone="accent"
        >
            {hasText ? <Markdown content={item.text} onOpenLink={onOpenLink} /> : null}

            {!hasText && item.images.length === 0 ? <p className={styles.placeholder}>Empty message</p> : null}

            <ImageAttachments
                className={styles.images}
                idPrefix={item.id}
                images={item.images}
                label={`${label} image`}
            />
        </CollapsibleBlock>
    );
}

/** Memoized extension message card (collapsed by default). */
export const CustomMessageBlock = memo(CustomMessageBlockInner);
