import type { LucideIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import {
    Collapsible,
    CollapsiblePanel,
    CollapsibleTrigger,
    Icon,
    LoadingIndicator,
    type LoadingIndicatorKind,
    type LoadingIndicatorStatus,
} from "@components";
import { ChevronRight } from "lucide-react";

import { cn } from "@/shared/utils";

import styles from "./Disclosure.module.css";

/** Activity glyph configuration rendered in place of a static Lucide icon. */
export interface DisclosureIndicator {
    readonly kind: LoadingIndicatorKind;
    readonly status: LoadingIndicatorStatus;
}

/** Props of {@link Disclosure}. */
export type DisclosureProps = {
    readonly children: ReactNode;
    readonly className?: string | undefined;
    readonly label: string;
    readonly meta?: ReactNode | undefined;
    readonly metaRunning?: boolean | undefined;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly open?: boolean | undefined;
    readonly streaming?: boolean | undefined;
    readonly summary?: string | undefined;
    readonly tone?: "accent" | "error" | "neutral" | "primary" | undefined;
} & (
    | { readonly icon: LucideIcon; readonly indicator?: undefined }
    | { readonly icon?: undefined; readonly indicator: DisclosureIndicator }
);

/** Shared disclosure shell for transcript rows using Base UI Collapsible. */
export function Disclosure({
    children,
    className,
    icon: LeadingIcon,
    indicator,
    label,
    meta,
    metaRunning = false,
    onOpenChange,
    open,
    streaming = false,
    summary,
    tone = "neutral",
}: DisclosureProps): ReactElement {
    return (
        <Collapsible
            className={cn(styles.root, className)}
            data-tone={tone}
            onOpenChange={(nextOpen) => {
                onOpenChange?.(nextOpen);
            }}
            open={open}
        >
            <CollapsibleTrigger className={styles.trigger}>
                <Icon className={styles.icon} size="no-container">
                    {indicator !== undefined ? (
                        <LoadingIndicator
                            className={styles.glyph}
                            kind={indicator.kind}
                            size={16}
                            status={indicator.status}
                        />
                    ) : (
                        <LeadingIcon strokeWidth={1.75} />
                    )}
                </Icon>
                <span className={styles.label} data-streaming={streaming ? "true" : undefined}>
                    {label}
                </span>
                {summary !== undefined ? <span className={styles.summary}>{summary}</span> : null}
                {meta !== undefined ? (
                    <span className={styles.meta} data-running={metaRunning ? "true" : undefined}>
                        {meta}
                    </span>
                ) : null}
                <Icon className={styles.chevron} size="no-container">
                    <ChevronRight strokeWidth={1.75} />
                </Icon>
            </CollapsibleTrigger>

            <CollapsiblePanel>{children}</CollapsiblePanel>
        </Collapsible>
    );
}
