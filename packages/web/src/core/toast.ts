// The folder barrel also exports ToastProvider, whose CSS import would break the Node unit tests
// that import this module. Keep the manager import on the JS-only entry.
import { createToastManager } from "@components/Toast/useToast";

/**
 * The one toast manager of the app.
 *
 * It lives outside React so a hook, a store callback or a component reports to
 * the same stack. `app/providers.tsx` gives it to the single `ToastProvider`.
 */
export const toastManager = createToastManager();

/** One message to show in the app toast stack. */
export type AppToast = {
    /** An action that stays visible until the toast is dismissed. */
    action?: { label: string; onClick: () => void } | undefined;
    /** The detail under the title. */
    description?: string | undefined;
    /** A stable identifier. A later toast with the same id replaces the earlier one. */
    id: string;
    /** Optional auto-dismiss override in ms; `0` keeps the toast until dismissed. */
    timeout?: number | undefined;
    /** The short line the toast announces. */
    title: string;
};

/** Shows one error in the app toast stack. */
export function showError(toast: AppToast): void {
    addToast("error", toast);
}

/** Shows one informational message in the app toast stack. */
export function showInfo(toast: AppToast): void {
    addToast("info", toast);
}

/** Shows one warning in the app toast stack. */
export function showWarning(toast: AppToast): void {
    addToast("warning", toast);
}

/**
 * Adds one typed toast.
 *
 * An error is announced urgently; info and warning are announced politely.
 * Warnings and errors default to no timeout in `useToast`; callers can pass
 * `timeout: 0` on info toasts that carry a user action.
 */
function addToast(type: "error" | "info" | "warning", toast: AppToast): void {
    toastManager.add({
        actionProps:
            toast.action === undefined
                ? undefined
                : {
                      children: toast.action.label,
                      onClick: toast.action.onClick,
                  },
        description: toast.description,
        id: toast.id,
        priority: type === "error" ? "high" : "low",
        ...(toast.timeout === undefined ? {} : { timeout: toast.timeout }),
        title: toast.title,
        type,
    });
}
