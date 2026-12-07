import { Markdown } from "@components";
import { Sparkles } from "lucide-react";
import { memo, type ReactElement } from "react";

import type { TranscriptSkillItem } from "../../../../store";

import { CollapsibleBlock } from "../CollapsibleBlock";
import styles from "./SkillInvocationBlock.module.css";

/** Props of {@link SkillInvocationBlock}. */
export interface SkillInvocationBlockProps {
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly item: TranscriptSkillItem;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly open?: boolean | undefined;
}

function SkillInvocationBlockInner({
    className,
    defaultOpen = false,
    item,
    onOpenChange,
    onOpenLink,
    open,
}: SkillInvocationBlockProps): ReactElement {
    return (
        <CollapsibleBlock
            className={className}
            defaultOpen={defaultOpen}
            icon={Sparkles}
            label={`[skill] ${item.name}`}
            onOpenChange={onOpenChange}
            open={open}
            scrollLabel={`${item.name} skill details`}
            tone="accent"
        >
            <Markdown content={item.content} onOpenLink={onOpenLink} />
            <p className={styles.location}>{item.location}</p>
        </CollapsibleBlock>
    );
}

/** Memoized `/skill:` invocation card (collapsed by default). */
export const SkillInvocationBlock = memo(SkillInvocationBlockInner);
