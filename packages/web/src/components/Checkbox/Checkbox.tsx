import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import { type ReactNode, useId } from "react";

import { cn } from "@/lib";

import styles from "./Checkbox.module.css";

export type CheckboxProps = {
    /** Controlled checked state. */
    checked: boolean;
    /** Styles the row. */
    className?: string | undefined;
    /** Supporting text below the label. */
    description?: ReactNode;
    /** Prevents the toggle. */
    disabled?: boolean;
    /** Text of the option. Clicking it toggles the box. */
    label: ReactNode;
    /** Hidden input name used by a surrounding form. */
    name?: string;
    /** Runs with the next checked state. */
    onCheckedChange: (checked: boolean) => void;
};

/**
 * A labelled checkbox built on Base UI Checkbox. The 16px box draws its 12px
 * check directly, because an Icon box would repeat the control box. The label is
 * a real `<label>`, so the text and the box share one hit area; Base UI keeps
 * focus on the visible span, so the document focus rule draws its ring there.
 * The description sits beside the control as supporting text.
 *
 * A bare checkbox submits through the native form. `Form.onFormSubmit` only
 * collects Field-registered controls, so read the value through native
 * submission when that callback is used.
 */
export function Checkbox({
    checked,
    className,
    description,
    disabled = false,
    label,
    name,
    onCheckedChange,
}: CheckboxProps) {
    const id = useId();
    const hasDescription =
        description !== undefined && description !== null && description !== false && description !== "";
    const descriptionId = hasDescription ? `${id}-description` : undefined;

    return (
        <div className={cn(styles.row, className)} data-disabled={disabled || undefined}>
            <BaseCheckbox.Root
                aria-describedby={descriptionId}
                checked={checked}
                className={styles.box}
                data-slot="checkbox"
                disabled={disabled}
                id={id}
                name={name}
                onCheckedChange={(nextChecked) => {
                    onCheckedChange(nextChecked);
                }}
            >
                <BaseCheckbox.Indicator className={styles.indicator} data-slot="checkbox-indicator">
                    <Check aria-hidden="true" />
                </BaseCheckbox.Indicator>
            </BaseCheckbox.Root>
            <div className={styles.text}>
                <label className={styles.label} htmlFor={id} id={`${id}-label`}>
                    {label}
                </label>
                {hasDescription ? (
                    <p className={styles.description} id={descriptionId}>
                        {description}
                    </p>
                ) : null}
            </div>
        </div>
    );
}
