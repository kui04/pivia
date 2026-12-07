import type { ComponentProps, ReactElement, ReactNode } from "react";

import { Dialog as BaseDialog } from "@base-ui/react/dialog";

import { cn } from "@/shared/utils";

import styles from "./DialogSurface.module.css";

export type DialogProps = {
    /** Dialog content, composed from the exported title, description and action parts. */
    children: ReactNode;
    /** Styles the dialog popup. */
    className?: string | undefined;
    /** Initial focus target. Base UI defaults to the first tabbable field. */
    initialFocus?: ComponentProps<typeof BaseDialog.Popup>["initialFocus"];
    /** Element that opens the dialog. Omit it for a fully controlled dialog. */
    trigger?: ReactElement | undefined;
} & RootProps;

type DialogActionsProps = ComponentProps<"div">;

type DialogCloseProps = {
    className?: string | undefined;
} & Omit<ComponentProps<typeof BaseDialog.Close>, "className">;

type DialogDescriptionProps = {
    className?: string | undefined;
} & Omit<ComponentProps<typeof BaseDialog.Description>, "className">;

type DialogHeaderProps = ComponentProps<"div">;

type DialogTitleProps = {
    className?: string | undefined;
} & Omit<ComponentProps<typeof BaseDialog.Title>, "className">;

type RootProps = Omit<ComponentProps<typeof BaseDialog.Root>, "children">;

/**
 * The base dialog shell built on Base UI Dialog. It renders the backdrop,
 * centered viewport and popup with the shared layout and surface styles, but
 * owns no title, body or action buttons. Compose those from DialogHeader,
 * DialogTitle, DialogDescription, DialogActions and DialogClose, or put a Form
 * inside the popup. Base UI owns focus trapping, scroll lock, Escape and focus
 * return.
 */
export function Dialog({ children, className, initialFocus, modal, trigger, ...props }: DialogProps) {
    const isModal = modal === undefined || modal === true;

    return (
        <BaseDialog.Root {...props} modal={modal}>
            {trigger === undefined ? null : <BaseDialog.Trigger render={trigger} />}
            <BaseDialog.Portal>
                <BaseDialog.Backdrop className={styles.backdrop} data-slot="dialog-backdrop" />
                <BaseDialog.Viewport className={styles.viewport} data-slot="dialog-viewport">
                    <BaseDialog.Popup
                        aria-modal={isModal ? "true" : undefined}
                        className={cn(styles.popup, className)}
                        data-slot="dialog"
                        initialFocus={initialFocus}
                    >
                        {children}
                    </BaseDialog.Popup>
                </BaseDialog.Viewport>
            </BaseDialog.Portal>
        </BaseDialog.Root>
    );
}

export function DialogActions({ className, ...props }: DialogActionsProps) {
    return <div {...props} className={cn(styles.actions, className)} data-slot="dialog-actions" />;
}

export function DialogClose({ className, ...props }: DialogCloseProps) {
    return <BaseDialog.Close {...props} className={className} data-slot="dialog-close" />;
}

export function DialogDescription({ className, ...props }: DialogDescriptionProps) {
    return (
        <BaseDialog.Description
            {...props}
            className={cn(styles.description, className)}
            data-slot="dialog-description"
        />
    );
}

export function DialogHeader({ className, ...props }: DialogHeaderProps) {
    return <div {...props} className={cn(styles.header, className)} data-slot="dialog-header" />;
}

export function DialogTitle({ className, ...props }: DialogTitleProps) {
    return <BaseDialog.Title {...props} className={cn(styles.title, className)} data-slot="dialog-title" />;
}
