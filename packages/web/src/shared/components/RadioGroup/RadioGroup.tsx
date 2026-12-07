import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { type ReactElement, type ReactNode, useId } from "react";

import { cn } from "@/shared/utils";

import styles from "./RadioGroup.module.css";

/** Props of one radio item. */
export interface RadioGroupItemProps {
    /** Visible label; clicking it selects the item. */
    readonly children: ReactNode;
    /** Styles the item row. */
    readonly className?: string | undefined;
    /** Prevents selecting this item. */
    readonly disabled?: boolean | undefined;
    /** Value reported when this item is selected. */
    readonly value: string;
}

/** Props of the radio group root. Wrap it in `Fieldset` for a visible legend. */
export interface RadioGroupProps {
    /** Accessible name when the group is used without `Fieldset`. */
    readonly ariaLabel?: string | undefined;
    /** One or more {@link RadioGroupItem} children. */
    readonly children: ReactNode;
    /** Styles the group element. */
    readonly className?: string | undefined;
    /** Initial value when uncontrolled. */
    readonly defaultValue?: null | string | undefined;
    /** Prevents interaction with every item. */
    readonly disabled?: boolean | undefined;
    /** Hidden input name used by a surrounding form. */
    readonly name?: string | undefined;
    /** Runs with the next selected value. */
    readonly onValueChange?: ((value: string) => void) | undefined;
    /** Requires a selection before the surrounding form submits. */
    readonly required?: boolean | undefined;
    /** Controlled value of the selected item; `null` selects nothing. */
    readonly value?: null | string | undefined;
}

/**
 * A single-select group built on Base UI Radio Group.
 *
 * Arrow keys move between items, Space selects the focused item, and the group exposes
 * `role="radiogroup"` with every label connected to its control. Callers own the confirm action,
 * so a selection never submits on its own. `value` stays controlled when the caller passes it,
 * including `null` for "nothing selected".
 */
export function RadioGroup({
    ariaLabel,
    children,
    className,
    defaultValue,
    disabled,
    name,
    onValueChange,
    required,
    value,
}: RadioGroupProps): ReactElement {
    return (
        <BaseRadioGroup<null | string>
            aria-label={ariaLabel}
            className={cn(styles.group, className)}
            data-slot="radio-group"
            defaultValue={defaultValue}
            disabled={disabled}
            name={name}
            onValueChange={
                onValueChange === undefined
                    ? undefined
                    : (next: null | string) => {
                          if (next !== null) {
                              onValueChange(next);
                          }
                      }
            }
            required={required}
            value={value}
        >
            {children}
        </BaseRadioGroup>
    );
}

/**
 * One labelled option of a {@link RadioGroup}.
 *
 * The label is a real `<label>`, so the text and the control share one hit area and focus stays on
 * the visible radio element. The label id is wired through `aria-labelledby` because a custom
 * `role="radio"` span takes no name from the wrapping label alone.
 */
export function RadioGroupItem({ children, className, disabled, value }: RadioGroupItemProps): ReactElement {
    const labelId = useId();

    return (
        <label className={cn(styles.item, className)} data-slot="radio-group-item">
            <BaseRadio.Root aria-labelledby={labelId} className={styles.control} disabled={disabled} value={value}>
                <BaseRadio.Indicator className={styles.indicator} />
            </BaseRadio.Root>
            <span className={styles.label} id={labelId}>
                {children}
            </span>
        </label>
    );
}
