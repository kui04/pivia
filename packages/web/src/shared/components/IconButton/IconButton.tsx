import type { ComponentProps, ReactNode } from "react";

import { Button } from "@base-ui/react/button";
import { Tooltip } from "@base-ui/react/tooltip";

import { cn } from "@/shared/utils";

import { Icon, type IconSize } from "../Icon";
import styles from "./IconButton.module.css";

const radiusClasses = {
    "extra-small": styles.radiusExtraSmall,
    full: styles.radiusFull,
    large: styles.radiusLarge,
    medium: styles.radiusMedium,
    none: styles.radiusNone,
    small: styles.radiusSmall,
} as const;

export type IconButtonProps = {
    /** Glyph element, usually a Lucide icon. It is wrapped in Icon. */
    children: ReactNode;
    className?: string | undefined;
    /** Accessible name; an icon-only button has no visible text. It is also the tooltip text. */
    label: string;
    /** Border radius from the shape scale. Defaults to the 4px extra-small corner. */
    radius?: IconButtonRadius;
    /** Icon box size. `md` is 24px, the smallest comfortable pointer target; `sm` is a 12px glyph in a 16px box; `no-container` is a bare 16px glyph. */
    size?: IconSize;
} & Omit<ComponentProps<typeof Button>, "aria-label" | "children" | "className">;

export type IconButtonRadius = keyof typeof radiusClasses;

/**
 * An icon-only button built on the Base UI Button and Tooltip, so button
 * semantics, `render` composition and the hover/focus tooltip come from there.
 * The glyph always goes through Icon, and `aria-pressed` paints the toggle state.
 */
export function IconButton({
    children,
    className,
    label,
    radius = "extra-small",
    size = "md",
    ...props
}: IconButtonProps) {
    return (
        <Tooltip.Root>
            <Tooltip.Trigger
                render={
                    <Button
                        aria-label={label}
                        className={cn(styles.button, radiusClasses[radius], className)}
                        {...props}
                    />
                }
            >
                <Icon size={size}>{children}</Icon>
            </Tooltip.Trigger>
            <Tooltip.Portal>
                <Tooltip.Positioner className={styles.positioner} sideOffset={4}>
                    <Tooltip.Popup className={styles.tooltip}>{label}</Tooltip.Popup>
                </Tooltip.Positioner>
            </Tooltip.Portal>
        </Tooltip.Root>
    );
}
