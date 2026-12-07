import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { cn } from "@/shared/utils";

import { Icon } from "../Icon";
import styles from "./Select.module.css";

export type SelectOption = {
    disabled?: boolean | undefined;
    label: ReactNode;
    value: string;
};

export type SelectProps = {
    /** Accessible name when the Select is used without Field. */
    ariaLabel?: string;
    /** Styles the trigger. */
    className?: string | undefined;
    /** Initial selected value when uncontrolled. */
    defaultValue?: null | string;
    disabled?: boolean;
    /** Whether the popup locks interaction with the rest of the page. Defaults to false. */
    modal?: boolean;
    /** Hidden input name used by a surrounding form. Field's name takes precedence. */
    name?: string;
    /** Runs with the next selected value; null means no selection. */
    onValueChange?: ((value: null | string) => void) | undefined;
    /** Options in display order. */
    options: readonly SelectOption[];
    /** Text shown when no value is selected. */
    placeholder?: string;
    readOnly?: boolean;
    required?: boolean;
    /** Controlled selected value. */
    value?: null | string;
};

/**
 * A single-select control built on Base UI Select. Wrap it in Field for a
 * visible label, description and error. The selected label comes from
 * `options`, the hidden input can submit with a form, and the popup is
 * non-modal by default so it can sit inside a Dialog.
 */
export function Select({
    ariaLabel,
    className,
    defaultValue,
    disabled = false,
    modal = false,
    name,
    onValueChange,
    options,
    placeholder = "Select an option",
    readOnly = false,
    required = false,
    value,
}: SelectProps) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [triggerLabelledBy, setTriggerLabelledBy] = useState<string | undefined>(undefined);

    const syncTriggerLabel = (open: boolean): void => {
        if (!open) {
            return;
        }

        // Base UI labels the trigger from Field, but its listbox has no name of its own.
        // Copy the trigger's label reference so the open popup is named as well.
        setTriggerLabelledBy(triggerRef.current?.getAttribute("aria-labelledby") ?? undefined);
    };

    return (
        <BaseSelect.Root
            defaultValue={defaultValue}
            disabled={disabled}
            items={options}
            modal={modal}
            name={name}
            onOpenChange={(open) => {
                syncTriggerLabel(open);
            }}
            onValueChange={(nextValue) => {
                onValueChange?.(nextValue);
            }}
            readOnly={readOnly}
            required={required}
            value={value}
        >
            <BaseSelect.Trigger
                aria-label={ariaLabel}
                className={cn(styles.trigger, className)}
                data-slot="select-trigger"
                ref={triggerRef}
            >
                <BaseSelect.Value className={styles.value} data-slot="select-value" placeholder={placeholder} />
                <BaseSelect.Icon className={styles.chevron} data-slot="select-icon">
                    <Icon size="no-container">
                        <ChevronDown />
                    </Icon>
                </BaseSelect.Icon>
            </BaseSelect.Trigger>
            <BaseSelect.Portal>
                <BaseSelect.Positioner alignItemWithTrigger={false} className={styles.positioner} sideOffset={4}>
                    <BaseSelect.Popup className={styles.popup} data-slot="select-popup">
                        <BaseSelect.List
                            aria-label={triggerLabelledBy === undefined ? ariaLabel : undefined}
                            aria-labelledby={triggerLabelledBy}
                            className={styles.list}
                            data-slot="select-list"
                        >
                            {options.map((option) => (
                                <BaseSelect.Item
                                    className={styles.item}
                                    data-slot="select-item"
                                    disabled={option.disabled}
                                    key={option.value}
                                    value={option.value}
                                >
                                    <BaseSelect.ItemText className={styles.itemText} data-slot="select-item-text">
                                        {option.label}
                                    </BaseSelect.ItemText>
                                    <span className={styles.indicatorSlot}>
                                        <BaseSelect.ItemIndicator
                                            className={styles.indicator}
                                            data-slot="select-item-indicator"
                                        >
                                            <Icon size="no-container">
                                                <Check />
                                            </Icon>
                                        </BaseSelect.ItemIndicator>
                                    </span>
                                </BaseSelect.Item>
                            ))}
                        </BaseSelect.List>
                    </BaseSelect.Popup>
                </BaseSelect.Positioner>
            </BaseSelect.Portal>
        </BaseSelect.Root>
    );
}
