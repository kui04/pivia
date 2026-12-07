import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * Subscribe to a CSS media query via `matchMedia`.
 *
 * Returns `false` when `window.matchMedia` is unavailable (e.g. Node unit tests).
 */
export function useMediaQuery(query: string): boolean {
    const mediaQueryList = useMemo(
        () =>
            typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null,
        [query],
    );

    const subscribe = useCallback(
        (onChange: () => void) => {
            if (mediaQueryList === null) {
                return () => {};
            }
            mediaQueryList.addEventListener("change", onChange);
            return () => {
                mediaQueryList.removeEventListener("change", onChange);
            };
        },
        [mediaQueryList],
    );

    const getSnapshot = useCallback(() => mediaQueryList?.matches ?? false, [mediaQueryList]);

    return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
