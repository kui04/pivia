import { type KeyboardEvent, useCallback, useRef } from "react";

import { isImeComposition } from "@/shared/utils";

/** Controls of a form modal whose body reports whether a submit is in flight. */
export interface BusyDialog {
    /** Close unconditionally, for example after the body finished its submit. */
    readonly closeModal: () => void;
    /** Report the body's submit state so a close request can be refused meanwhile. */
    readonly handleBusyChange: (busy: boolean) => void;
    /** Open-state callback that ignores a close request while the body is busy. */
    readonly handleOpenChange: (nextOpen: boolean) => void;
}

/**
 * Let an active IME dismiss its candidate bar or confirm text without closing or submitting the modal.
 */
export function keepImeInputFromSubmitting(event: KeyboardEvent<HTMLInputElement>): void {
    if (!isImeComposition(event.nativeEvent)) {
        return;
    }
    if (event.key === "Escape") {
        event.stopPropagation();
        event.nativeEvent.stopPropagation();
    } else if (event.key === "Enter") {
        event.preventDefault();
    }
}

/**
 * Keep a form modal open while its body is submitting.
 *
 * The body reports its busy state through {@link BusyDialog.handleBusyChange}. A close request that
 * arrives meanwhile is ignored, so a create or rename request cannot be dismissed mid-flight.
 */
export function useBusyDialog(onOpenChange: (open: boolean) => void): BusyDialog {
    const busyRef = useRef(false);

    const handleBusyChange = useCallback((busy: boolean): void => {
        busyRef.current = busy;
    }, []);

    const handleOpenChange = useCallback(
        (nextOpen: boolean): void => {
            if (!nextOpen && busyRef.current) {
                return;
            }
            onOpenChange(nextOpen);
        },
        [onOpenChange],
    );

    const closeModal = useCallback((): void => {
        busyRef.current = false;
        onOpenChange(false);
    }, [onOpenChange]);

    return { closeModal, handleBusyChange, handleOpenChange };
}
