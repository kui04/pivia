import type { ComponentProps, ReactNode } from "react";

import { Fieldset as BaseFieldset } from "@base-ui/react/fieldset";

import { cn } from "@/shared/utils";

import styles from "./Fieldset.module.css";

export type FieldsetProps = {
    /** The related fields. */
    children: ReactNode;
    /** Styles the fieldset element. */
    className?: string | undefined;
    /** Legend that names the group of controls. */
    legend: ReactNode;
    /** Styles the legend. */
    legendClassName?: string | undefined;
} & BaseFieldsetProps;

type BaseFieldsetProps = Omit<ComponentProps<typeof BaseFieldset.Root>, "children">;

/**
 * A group of related fields built on Base UI Fieldset. The legend supplies the
 * accessible group name; a disabled fieldset disables Field descendants through
 * Base UI's context.
 */
export function Fieldset({ children, className, legend, legendClassName, ...props }: FieldsetProps) {
    return (
        <BaseFieldset.Root {...props} className={cn(styles.fieldset, className)} data-slot="fieldset">
            <BaseFieldset.Legend className={cn(styles.legend, legendClassName)} data-slot="fieldset-legend">
                {legend}
            </BaseFieldset.Legend>
            <div className={styles.content}>{children}</div>
        </BaseFieldset.Root>
    );
}
