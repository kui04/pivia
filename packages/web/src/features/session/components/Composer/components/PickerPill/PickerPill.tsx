import type { ComponentProps, ReactElement } from "react";

import { Button as BaseButton } from "@base-ui/react/button";

import { cn } from "@/shared/utils";

import styles from "./PickerPill.module.css";

/** Props of {@link PickerPill}. */
export type PickerPillProps = {
    readonly className?: string | undefined;
} & Omit<ComponentProps<typeof BaseButton>, "className">;

/**
 * Borderless compact trigger button used in the composer footer for model and thinking pickers.
 */
export function PickerPill({ className, ...props }: PickerPillProps): ReactElement {
    return <BaseButton {...props} className={cn(styles.pill, className)} data-slot="picker-pill" type="button" />;
}
