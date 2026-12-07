import { useCallback, useState } from "react";

/** Options of {@link useDisclosure}. */
export interface UseDisclosureOptions {
    readonly defaultOpen?: boolean | undefined;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly open?: boolean | undefined;
}

/**
 * Mirror Base UI `Collapsible` open state for callers whose scroll observers or formatting
 * depend on whether the panel is currently expanded.
 */
export function useDisclosure({ defaultOpen = false, onOpenChange, open: controlledOpen }: UseDisclosureOptions = {}): {
    readonly onOpenChange: (nextOpen: boolean) => void;
    readonly open: boolean;
} {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const isControlled = controlledOpen !== undefined;
    const open = isControlled ? controlledOpen : uncontrolledOpen;

    const handleOpenChange = useCallback(
        (nextOpen: boolean) => {
            if (!isControlled) {
                setUncontrolledOpen(nextOpen);
            }
            onOpenChange?.(nextOpen);
        },
        [isControlled, onOpenChange],
    );

    return { onOpenChange: handleOpenChange, open };
}
