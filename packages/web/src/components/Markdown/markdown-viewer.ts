import type { MarkdownImage } from "./markdown-content";

/** The image viewer is either open on an image or closed after showing one. */
export type MarkdownViewer =
    | { readonly image: MarkdownImage; readonly kind: "open" }
    | { readonly kind: "closed"; readonly lastImage: MarkdownImage | undefined };

/** The viewer before any image opens. */
export const CLOSED_VIEWER: MarkdownViewer = { kind: "closed", lastImage: undefined };

/** Closes the viewer and keeps the image for its exit transition. */
export function closeViewer(viewer: MarkdownViewer): MarkdownViewer {
    return viewer.kind === "open" ? { kind: "closed", lastImage: viewer.image } : viewer;
}

/** Opens the viewer on `image`. */
export function openViewer(image: MarkdownImage): MarkdownViewer {
    return { image, kind: "open" };
}

/** The image to render while the viewer is open or closing. */
export function visibleViewerImage(viewer: MarkdownViewer): MarkdownImage | undefined {
    return viewer.kind === "open" ? viewer.image : viewer.lastImage;
}
