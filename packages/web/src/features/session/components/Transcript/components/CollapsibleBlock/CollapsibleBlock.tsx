import type { LucideIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { useDisclosure } from "../../useDisclosure";
import { Disclosure, type DisclosureIndicator } from "../Disclosure";
import { RailScrollArea } from "../RailScrollArea";
import styles from "./CollapsibleBlock.module.css";

/** Props of {@link CollapsibleBlock}. */
export type CollapsibleBlockProps = {
    readonly children: ReactNode;
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly label: string;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly open?: boolean | undefined;
    readonly scrollLabel: string;
    readonly streaming?: boolean | undefined;
    readonly tone?: "accent" | "neutral" | undefined;
} & (
    | { readonly icon: LucideIcon; readonly indicator?: undefined }
    | { readonly icon?: undefined; readonly indicator: DisclosureIndicator }
);

/** Secondary collapsible row pairing {@link Disclosure} with a bounded {@link RailScrollArea} body. */
export function CollapsibleBlock({
    children,
    className,
    defaultOpen = false,
    icon,
    indicator,
    label,
    onOpenChange,
    open: controlledOpen,
    scrollLabel,
    streaming = false,
    tone = "neutral",
}: CollapsibleBlockProps): ReactElement {
    const { onOpenChange: handleOpenChange, open } = useDisclosure({
        defaultOpen,
        onOpenChange,
        open: controlledOpen,
    });

    const leading = indicator !== undefined ? { indicator } : { icon };

    return (
        <Disclosure
            {...leading}
            className={className}
            label={label}
            onOpenChange={handleOpenChange}
            open={open}
            streaming={streaming}
            tone={tone}
        >
            <RailScrollArea
                contentClassName={styles.contentBody}
                enabled={open}
                indent="body"
                label={scrollLabel}
                maxHeight="md"
                streaming={streaming}
            >
                {children}
            </RailScrollArea>
        </Disclosure>
    );
}
