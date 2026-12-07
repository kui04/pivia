import { useCallback, useState } from "react";

/** Controlled selection and dialog state for opening one image in {@link ImageViewer}. */
export interface ImageViewerState<Selection> {
    readonly onOpenChange: (open: boolean) => void;
    readonly open: boolean;
    readonly selection: Selection | undefined;
    readonly show: (selection: Selection) => void;
}

/**
 * Track which thumbnail the shared `ImageViewer` displays.
 *
 * Preserves the previous selection during closing transitions so the image does not vanish
 * before the dialog exit animation completes.
 */
export function useImageViewer<Selection>(): ImageViewerState<Selection> {
    const [viewer, setViewer] = useState<{ readonly open: boolean; readonly selection: Selection } | null>(null);

    const show = useCallback((selection: Selection) => {
        setViewer({ open: true, selection });
    }, []);

    const onOpenChange = useCallback((open: boolean) => {
        setViewer((previous) =>
            previous === null || open ? previous : { open: false, selection: previous.selection },
        );
    }, []);

    return {
        onOpenChange,
        open: viewer?.open ?? false,
        selection: viewer?.selection,
        show,
    };
}
