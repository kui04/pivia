import type { ComponentProps, ReactNode } from "react";

import { Field as BaseField } from "@base-ui/react/field";

import { cn } from "@/shared/utils";

import styles from "./Field.module.css";

export type FieldProps = {
    /** The control to label and validate, such as Input or Select. */
    children: ReactNode;
    /** Styles the field wrapper. */
    className?: string | undefined;
    /** Supporting text below the control. */
    description?: ReactNode;
    /** External error message. It marks the field invalid and replaces the native validation message. */
    error?: ReactNode;
    /** Marks the field invalid without showing a message. */
    invalid?: boolean | undefined;
    /** Visible label associated with the wrapped control. */
    label: ReactNode;
    /**
     * Whether the label renders as a native `<label>`. Keep true for inputs; set
     * false for button-like controls such as Select so a click does not also
     * open the control.
     */
    nativeLabel?: boolean;
} & BaseFieldProps;

type BaseFieldProps = Omit<ComponentProps<typeof BaseField.Root>, "children" | "invalid">;

/**
 * A labelled field built on Base UI Field. Base UI connects the label,
 * description, validation message and control, tracks dirty/filled/touched
 * state and blocks submission through a Form when native constraints fail.
 * Pass `nativeLabel={false}` for a Select trigger.
 */
export function Field({
    children,
    className,
    description,
    error,
    invalid = false,
    label,
    nativeLabel = true,
    ...props
}: FieldProps) {
    const hasDescription =
        description !== undefined && description !== null && description !== false && description !== "";
    const hasError = error !== undefined && error !== null && error !== false && error !== "";
    const labelElement = nativeLabel ? undefined : <div />;

    return (
        <BaseField.Root
            {...props}
            className={cn(styles.field, className)}
            data-slot="field"
            invalid={hasError || invalid}
        >
            <BaseField.Label
                className={styles.label}
                data-slot="field-label"
                nativeLabel={nativeLabel}
                render={labelElement}
            >
                {label}
            </BaseField.Label>
            {children}
            <div className={styles.messages} data-slot="field-messages">
                {hasDescription ? (
                    <BaseField.Description className={styles.description} data-slot="field-description">
                        {description}
                    </BaseField.Description>
                ) : null}
                {hasError ? (
                    <BaseField.Error className={styles.error} data-slot="field-error" match={true} role="alert">
                        {error}
                    </BaseField.Error>
                ) : (
                    <BaseField.Error className={styles.error} data-slot="field-error" role="alert" />
                )}
            </div>
        </BaseField.Root>
    );
}
