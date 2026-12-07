import type { ComponentProps, ReactNode } from "react";

import { Toast as BaseToast } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";

import { cn } from "@/shared/utils";

import { Icon } from "../Icon";
import styles from "./Toast.module.css";

export type ToastPosition = "bottom-center" | "bottom-left" | "bottom-right" | "top-center" | "top-left" | "top-right";

export type ToastProviderProps = {
    /** Accessible name for the live region. Defaults to "Toasts". */
    label?: string | undefined;
    /** Where the stack sits in the viewport. Defaults to "bottom-right". */
    position?: ToastPosition;
    /** Class on the fixed viewport, which is portaled outside the app tree. */
    viewportClassName?: string | undefined;
} & BaseProviderProps;

type BaseProviderProps = ComponentProps<typeof BaseToast.Provider>;

/**
 * Wraps Base UI Toast and renders the single fixed viewport for the app.
 * Children call `useToast()` to add messages. Base UI owns timers, the
 * stack limit, keyboard navigation, swipe dismissal and the live-region
 * semantics.
 */
export function ToastProvider({
    children,
    label = "Toasts",
    position = "bottom-right",
    viewportClassName,
    ...props
}: ToastProviderProps) {
    return (
        <BaseToast.Provider {...props}>
            {children}
            <BaseToast.Portal>
                <BaseToast.Viewport
                    aria-label={label}
                    className={cn(styles.viewport, viewportClassName)}
                    data-position={position}
                    data-slot="toast-viewport"
                >
                    <ToastList position={position} />
                </BaseToast.Viewport>
            </BaseToast.Portal>
        </BaseToast.Provider>
    );
}

function hasRenderableText(value: ReactNode): boolean {
    return value !== undefined && value !== null && value !== "";
}

function ToastList({ position }: { position: ToastPosition }) {
    const { toasts } = BaseToast.useToastManager();

    return toasts.map((toast) => {
        const statusIcon = statusIconFor(toast.type);
        const hasTitle = hasRenderableText(toast.title);
        const accessibleName = hasTitle ? undefined : "Toast";

        return (
            <BaseToast.Root
                aria-label={accessibleName}
                className={styles.toast}
                data-position={position}
                data-slot="toast"
                key={toast.id}
                swipeDirection={swipeDirectionsFor(position)}
                toast={toast}
            >
                <BaseToast.Content
                    className={cn(styles.content, statusIcon === null && styles.contentWithoutIcon)}
                    data-slot="toast-content"
                >
                    {statusIcon}
                    <div className={styles.text}>
                        <BaseToast.Title className={styles.title} />
                        <BaseToast.Description className={styles.description} />
                        <BaseToast.Action className={styles.action} type="button" />
                    </div>
                    {/* Base UI hides this visible control when collapsed; the CSS keeps it accessible only for the front toast. */}
                    <BaseToast.Close
                        aria-hidden={false}
                        aria-label="Dismiss toast"
                        className={styles.close}
                        data-slot="toast-close"
                        type="button"
                    >
                        <Icon size="no-container">
                            <X />
                        </Icon>
                    </BaseToast.Close>
                </BaseToast.Content>
            </BaseToast.Root>
        );
    });
}

const STATUS_ICONS: Readonly<Record<string, typeof Info>> = {
    error: CircleAlert,
    info: Info,
    success: CircleCheck,
    warning: TriangleAlert,
};

function statusIconFor(type: string | undefined) {
    const StatusIcon = type === undefined ? undefined : STATUS_ICONS[type];
    if (StatusIcon === undefined) {
        return null;
    }
    return (
        <span className={styles.statusIcon} data-slot="toast-icon">
            <Icon size="md">
                <StatusIcon />
            </Icon>
        </span>
    );
}

function swipeDirectionsFor(position: ToastPosition): ("down" | "left" | "right" | "up")[] {
    const vertical: "down" | "up" = position.startsWith("top") ? "up" : "down";

    if (position.endsWith("left")) {
        return [vertical, "left"];
    }

    if (position.endsWith("right")) {
        return [vertical, "right"];
    }

    return [vertical];
}
