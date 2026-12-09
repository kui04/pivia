import { memo, type ReactElement } from "react";

import { cn } from "@/shared/utils";

import type { TranscriptUserItem } from "../../../../model";

import { ImageAttachments } from "../ImageAttachments";
import bubbleStyles from "./Bubble.module.css";
import styles from "./UserMessage.module.css";

/** Props of {@link UserMessage}. */
export interface UserMessageProps {
    readonly className?: string | undefined;
    readonly item: TranscriptUserItem;
}

function UserMessageInner({ className, item }: UserMessageProps): ReactElement {
    const hasText = item.text.trim().length > 0;

    return (
        <div className={cn(styles.root, className)}>
            <ImageAttachments className={styles.images} idPrefix={item.id} images={item.images} label="Attachment" />

            {hasText || item.images.length === 0 ? (
                <div className={cn(bubbleStyles.bubble, styles.prompt)}>{item.text}</div>
            ) : null}
        </div>
    );
}

/** Memoized right-aligned user prompt bubble. */
export const UserMessage = memo(UserMessageInner);
