import type { ReactElement, ReactNode } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@components";

import { cn } from "@/shared/utils";

import { PickerPill } from "../PickerPill";
import pickerStyles from "./PickerMenu.module.css";

/** Props of {@link PickerPopover}. */
export interface PickerPopoverProps {
    readonly children: ReactNode;
    /** Accessible name of the popup dialog, such as "Model picker". */
    readonly dialogLabel: string;
    readonly disabled: boolean;
    /** Accessible name of the trigger pill, such as "Model: Claude Sonnet 4". */
    readonly label: string;
    readonly onOpenChange: (open: boolean) => void;
    readonly open: boolean;
    /** Pill sizing for this picker. */
    readonly pillClassName?: string | undefined;
    /** Popup sizing for this picker; the shared popup class is added here. */
    readonly popupClassName?: string | undefined;
    /** Tooltip of the trigger pill. */
    readonly title?: string | undefined;
    readonly triggerChildren: ReactNode;
}

/**
 * Trigger button and upward popover shared by the composer pickers.
 *
 * The popup opens above the composer and shifts horizontally to stay on screen, so a narrow
 * viewport does not flip it over the transcript.
 */
export function PickerPopover({
    children,
    dialogLabel,
    disabled,
    label,
    onOpenChange,
    open,
    pillClassName,
    popupClassName,
    title,
    triggerChildren,
}: PickerPopoverProps): ReactElement {
    return (
        <Popover onOpenChange={onOpenChange} open={open && !disabled}>
            <PopoverTrigger
                render={<PickerPill aria-label={label} className={pillClassName} disabled={disabled} title={title} />}
            >
                {triggerChildren}
            </PopoverTrigger>
            <PopoverContent
                align="start"
                aria-label={dialogLabel}
                className={cn(pickerStyles.popup, popupClassName)}
                collisionAvoidance={{ align: "shift", side: "none" }}
                side="top"
                sideOffset={10}
            >
                {children}
            </PopoverContent>
        </Popover>
    );
}
