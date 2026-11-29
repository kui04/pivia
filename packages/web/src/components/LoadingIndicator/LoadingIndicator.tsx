import type { ComponentProps } from "react";

import { Progress as BaseProgress } from "@base-ui/react/progress";

import { cn } from "@/lib";

import { Icon, type IconSize } from "../Icon";
import styles from "./LoadingIndicator.module.css";

export type LoadingIndicatorProps = {
    /** Styles the indicator root. */
    className?: string | undefined;
    /**
     * Accessible name for the progressbar role when `aria-labelledby` is not set.
     * Defaults to "Loading".
     */
    label?: string | undefined;
    /**
     * Box and glyph preset shared with Icon:
     * sm 16px with a 12px glyph, no-container 16px with a 16px glyph,
     * md 24px, lg 32px, xl 40px. Defaults to "md".
     */
    size?: IconSize | undefined;
} & BaseProgressRootProps;

type BaseProgressRootProps = Omit<
    ComponentProps<typeof BaseProgress.Root>,
    | "aria-label"
    | "aria-valuemax"
    | "aria-valuemin"
    | "aria-valuenow"
    | "aria-valuetext"
    | "children"
    | "className"
    | "format"
    | "getAriaValueText"
    | "locale"
    | "max"
    | "min"
    | "render"
    | "role"
    | "value"
>;

/**
 * An indeterminate circular loading indicator built on Base UI Progress and
 * sized with Icon so it aligns with buttons, inputs and icon rows. Base UI
 * supplies the `progressbar` role, indeterminate state attributes and the
 * screen-reader presentation node.
 */
export function LoadingIndicator({
    "aria-labelledby": ariaLabelledBy,
    className,
    label,
    size = "md",
    ...props
}: LoadingIndicatorProps) {
    const ariaLabel = ariaLabelledBy === undefined ? (label ?? "Loading") : undefined;

    return (
        <BaseProgress.Root
            {...props}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className={cn(styles.root, className)}
            data-size={size}
            data-slot="loading-indicator"
            render={<span />}
            value={null}
        >
            <Icon size={size}>
                <svg fill="none" viewBox="0 0 24 24">
                    <circle className={styles.track} cx="12" cy="12" r="9.5" />
                    <g className={styles.spinner}>
                        <circle className={styles.arc} cx="12" cy="12" pathLength={100} r="9.5" />
                    </g>
                </svg>
            </Icon>
        </BaseProgress.Root>
    );
}
