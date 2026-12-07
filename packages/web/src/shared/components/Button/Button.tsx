import type { ComponentProps } from "react";

import { Button as BaseButton } from "@base-ui/react/button";

import { cn } from "@/shared/utils";

import styles from "./Button.module.css";

type BaseButtonProps = Omit<ComponentProps<typeof BaseButton>, "className">;

const radiusClasses = {
    "extra-small": styles.radiusExtraSmall,
    full: styles.radiusFull,
    large: styles.radiusLarge,
    medium: styles.radiusMedium,
    none: styles.radiusNone,
    small: styles.radiusSmall,
} as const;

export type ButtonProps = {
    /** Styles the button element. */
    className?: string | undefined;
    /** Border radius from the shape scale. Defaults to the 8px small corner. */
    radius?: ButtonRadius;
    /** Size preset. `lg` uses larger type and padding for a prominent action. */
    size?: ButtonSize;
    /** Emphasis of the action. Defaults to `primary`. */
    variant?: ButtonVariant;
} & BaseButtonProps;

export type ButtonRadius = keyof typeof radiusClasses;

export type ButtonSize = "lg" | "md";

export type ButtonVariant = "ghost" | "primary" | "secondary";

/**
 * A native button built on Base UI Button. It keeps the button semantics, the
 * `render` composition and the disabled behaviour; this wrapper owns the
 * emphasis, the type and padding preset, and the radius.
 */
export function Button({ className, radius = "small", size = "md", variant = "primary", ...props }: ButtonProps) {
    return (
        <BaseButton
            {...props}
            className={cn(styles.button, radiusClasses[radius], className)}
            data-size={size}
            data-slot="button"
            data-variant={variant}
        />
    );
}
