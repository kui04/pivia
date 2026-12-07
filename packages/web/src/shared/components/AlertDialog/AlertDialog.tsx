import type { ComponentProps, MouseEventHandler, ReactElement, ReactNode } from "react";

import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";

import { cn } from "@/shared/utils";

import surface from "../Dialog/DialogSurface.module.css";
import styles from "./AlertDialog.module.css";

export type AlertDialogProps = {
    /** Text of the dismissive action. */
    cancelLabel?: string;
    /** Additional content between the description and the actions. */
    children?: ReactNode;
    /** Styles the dialog popup. */
    className?: string | undefined;
    /** Prevents the confirming action without changing the rest of the dialog. */
    confirmDisabled?: boolean;
    /** Text of the confirming action. */
    confirmLabel?: string;
    /** Supporting text that explains the consequence. */
    description?: ReactNode;
    /** Uses the error role for the confirming action. */
    destructive?: boolean;
    /** Runs when the confirming action is pressed. The dialog closes immediately after this handler. */
    onConfirm?: MouseEventHandler<HTMLButtonElement> | undefined;
    /** Heading that labels the dialog. */
    title: ReactNode;
    /**
     * Element that opens the dialog. Omit it for a fully controlled dialog.
     * When provided, it must forward DOM props and its ref to a native button.
     */
    trigger?: ReactElement | undefined;
} & RootProps;

type RootProps = Omit<ComponentProps<typeof BaseAlertDialog.Root>, "children" | "handle">;

/**
 * A modal alert dialog built on Base UI Alert Dialog. Base UI owns the modal
 * focus trap, scroll lock, Escape handling, focus return and the `alertdialog`
 * role; the backdrop and popup use the surface, scrim, shape, type and motion
 * tokens. The caller supplies the trigger and chooses whether the confirming
 * action is destructive.
 *
 * The dialog closes on either action. For an asynchronous confirmation, control
 * `open` and stop the close in `onOpenChange` until the work finishes.
 */
export function AlertDialog({
    cancelLabel = "Cancel",
    children,
    className,
    confirmDisabled = false,
    confirmLabel = "Confirm",
    description,
    destructive = false,
    onConfirm,
    title,
    trigger,
    ...props
}: AlertDialogProps) {
    return (
        <BaseAlertDialog.Root {...props}>
            {trigger === undefined ? null : <BaseAlertDialog.Trigger render={trigger} />}
            <BaseAlertDialog.Portal>
                <BaseAlertDialog.Backdrop className={surface.backdrop} data-slot="alert-dialog-backdrop" />
                <BaseAlertDialog.Viewport className={surface.viewport} data-slot="alert-dialog-viewport">
                    <BaseAlertDialog.Popup
                        aria-modal="true"
                        className={cn(surface.popup, styles.popup, className)}
                        data-slot="alert-dialog"
                    >
                        <div className={surface.header}>
                            <BaseAlertDialog.Title className={surface.title} data-slot="alert-dialog-title">
                                {title}
                            </BaseAlertDialog.Title>
                            {description === undefined || description === null ? null : (
                                <BaseAlertDialog.Description
                                    className={surface.description}
                                    data-slot="alert-dialog-description"
                                >
                                    {description}
                                </BaseAlertDialog.Description>
                            )}
                        </div>
                        {children === undefined || children === null ? null : (
                            <div className={styles.body}>{children}</div>
                        )}
                        <div className={cn(surface.actions, styles.actions)} data-slot="alert-dialog-actions">
                            <BaseAlertDialog.Close
                                className={cn(styles.action, styles.cancel)}
                                data-slot="alert-dialog-cancel"
                                type="button"
                            >
                                {cancelLabel}
                            </BaseAlertDialog.Close>
                            <BaseAlertDialog.Close
                                className={cn(styles.action, styles.confirm, destructive && styles.destructive)}
                                data-slot="alert-dialog-confirm"
                                data-variant={destructive ? "destructive" : "primary"}
                                disabled={confirmDisabled}
                                onClick={onConfirm}
                                type="button"
                            >
                                {confirmLabel}
                            </BaseAlertDialog.Close>
                        </div>
                    </BaseAlertDialog.Popup>
                </BaseAlertDialog.Viewport>
            </BaseAlertDialog.Portal>
        </BaseAlertDialog.Root>
    );
}
