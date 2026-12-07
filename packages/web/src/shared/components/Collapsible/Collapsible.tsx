import type { ComponentProps, ReactElement } from "react";

import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";

import { cn } from "@/shared/utils";

import styles from "./Collapsible.module.css";

export type CollapsiblePanelProps = {
    /** Styles the animated collapsible panel. */
    className?: string | undefined;
} & Omit<ComponentProps<typeof BaseCollapsible.Panel>, "className">;

export type CollapsibleProps = {
    /** Styles the collapsible root container. */
    className?: string | undefined;
} & Omit<ComponentProps<typeof BaseCollapsible.Root>, "className">;

export type CollapsibleTriggerProps = {
    /** Styles the trigger button. */
    className?: string | undefined;
} & Omit<ComponentProps<typeof BaseCollapsible.Trigger>, "className">;

/**
 * A collapsible region built on Base UI Collapsible.
 *
 * Compose with {@link CollapsibleTrigger} and {@link CollapsiblePanel}. Base UI owns the
 * open/closed state, `aria-expanded` and `aria-controls` wiring, panel height measurement
 * (`--collapsible-panel-height`), and unmount timing after close transitions.
 */
export function Collapsible({ className, ...props }: CollapsibleProps): ReactElement {
    return <BaseCollapsible.Root {...props} className={className} data-slot="collapsible" />;
}

/**
 * Animated content region paired with {@link CollapsibleTrigger}; unmounts while closed by default.
 */
export function CollapsiblePanel({ className, ...props }: CollapsiblePanelProps): ReactElement {
    return <BaseCollapsible.Panel {...props} className={cn(styles.panel, className)} data-slot="collapsible-panel" />;
}

/**
 * Button that toggles the enclosing {@link CollapsiblePanel}.
 */
export function CollapsibleTrigger({ className, ...props }: CollapsibleTriggerProps): ReactElement {
    return <BaseCollapsible.Trigger {...props} className={className} data-slot="collapsible-trigger" />;
}
