import type { ComponentProps, ReactElement, ReactNode } from "react";

import { Popover as BasePopover } from "@base-ui/react/popover";

import { cn } from "@/shared/utils";

import styles from "./Popover.module.css";

export type PopoverChangeEventDetails = BasePopover.Root.ChangeEventDetails;
export type PopoverCloseProps = {
    className?: string | undefined;
} & CloseProps;
export type PopoverContentProps = {
    /** Alignment along the anchor. Defaults to `"center"`. */
    align?: PositionerProps["align"];
    /** Offset along the alignment axis in pixels. */
    alignOffset?: PositionerProps["alignOffset"];
    /** Optional explicit positioning anchor. */
    anchor?: PositionerProps["anchor"];
    /** Styles the popup surface. */
    className?: string | undefined;
    /** Collision handling strategy on the side and alignment axes. */
    collisionAvoidance?: PositionerProps["collisionAvoidance"];
    /** Keeps the portal mounted while closed. */
    keepMounted?: PortalProps["keepMounted"];
    /** Styles the positioner wrapper. */
    positionerClassName?: string | undefined;
    /** Side of the anchor where the popup opens. Defaults to `"bottom"`. */
    side?: PositionerProps["side"];
    /** Distance in pixels between the anchor and the popup. Defaults to `8`. */
    sideOffset?: PositionerProps["sideOffset"];
} & PopupProps;
export type PopoverDescriptionProps = {
    className?: string | undefined;
} & DescriptionProps;
export type PopoverProps = {
    /** Popover trigger and content composition. */
    children: ReactNode;
} & RootProps;
export type PopoverTitleProps = {
    className?: string | undefined;
} & TitleProps;
export type PopoverTriggerProps = {
    className?: string | undefined;
} & TriggerProps;
type CloseProps = Omit<ComponentProps<typeof BasePopover.Close>, "className">;

type DescriptionProps = Omit<ComponentProps<typeof BasePopover.Description>, "className">;

type PopupProps = Omit<ComponentProps<typeof BasePopover.Popup>, "className">;

type PortalProps = ComponentProps<typeof BasePopover.Portal>;

type PositionerProps = ComponentProps<typeof BasePopover.Positioner>;

type RootProps = Omit<ComponentProps<typeof BasePopover.Root>, "children">;

type TitleProps = Omit<ComponentProps<typeof BasePopover.Title>, "className">;

type TriggerProps = Omit<ComponentProps<typeof BasePopover.Trigger>, "className">;

/**
 * Root container for an anchored non-modal popover built on Base UI Popover.
 */
export function Popover({ children, ...props }: PopoverProps): ReactElement {
    return <BasePopover.Root {...props}>{children}</BasePopover.Root>;
}

/**
 * Button that closes the enclosing {@link Popover}.
 */
export function PopoverClose({ className, ...props }: PopoverCloseProps): ReactElement {
    return (
        <BasePopover.Close {...props} data-slot="popover-close" {...(className === undefined ? {} : { className })} />
    );
}

/**
 * Portaled, positioned popup surface for an enclosing {@link Popover}.
 */
export function PopoverContent({
    align = "center",
    alignOffset,
    anchor,
    children,
    className,
    collisionAvoidance,
    keepMounted,
    positionerClassName,
    side = "bottom",
    sideOffset = 8,
    ...props
}: PopoverContentProps): ReactElement {
    return (
        <BasePopover.Portal {...(keepMounted === undefined ? {} : { keepMounted })}>
            <BasePopover.Positioner
                align={align}
                side={side}
                sideOffset={sideOffset}
                {...(alignOffset === undefined ? {} : { alignOffset })}
                {...(collisionAvoidance === undefined ? {} : { collisionAvoidance })}
                {...(anchor === undefined ? {} : { anchor })}
                className={cn(styles.positioner, positionerClassName)}
            >
                <BasePopover.Popup {...props} className={cn(styles.popup, className)} data-slot="popover">
                    {children}
                </BasePopover.Popup>
            </BasePopover.Positioner>
        </BasePopover.Portal>
    );
}

/**
 * Accessible description inside a {@link PopoverContent}.
 */
export function PopoverDescription({ className, ...props }: PopoverDescriptionProps): ReactElement {
    return (
        <BasePopover.Description
            {...props}
            data-slot="popover-description"
            {...(className === undefined ? {} : { className })}
        />
    );
}

/**
 * Accessible heading inside a {@link PopoverContent}.
 */
export function PopoverTitle({ className, ...props }: PopoverTitleProps): ReactElement {
    return (
        <BasePopover.Title {...props} data-slot="popover-title" {...(className === undefined ? {} : { className })} />
    );
}

/**
 * Trigger or anchor element for an enclosing {@link Popover}.
 */
export function PopoverTrigger({ className, ...props }: PopoverTriggerProps): ReactElement {
    return (
        <BasePopover.Trigger
            {...props}
            data-slot="popover-trigger"
            {...(className === undefined ? {} : { className })}
        />
    );
}
