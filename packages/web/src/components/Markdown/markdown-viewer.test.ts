import { describe, expect, it } from "vitest";

import type { MarkdownImage } from "./markdown-content";

import { CLOSED_VIEWER, closeViewer, type MarkdownViewer, openViewer, visibleViewerImage } from "./markdown-viewer";

const image: MarkdownImage = { alt: "A", src: "/a.png", title: undefined };
const open: MarkdownViewer = { image, kind: "open" };

describe("markdown viewer", () => {
    it("starts closed without an image", () => {
        expect(CLOSED_VIEWER).toEqual({ kind: "closed", lastImage: undefined });
        expect(visibleViewerImage(CLOSED_VIEWER)).toBeUndefined();
    });

    it("opens on the image it received", () => {
        expect(openViewer(image)).toEqual(open);
        expect(visibleViewerImage(open)).toBe(image);
    });

    it("keeps the image while the viewer closes", () => {
        expect(closeViewer(open)).toEqual({ kind: "closed", lastImage: image });
        expect(visibleViewerImage({ kind: "closed", lastImage: image })).toBe(image);
    });

    it("keeps an already closed viewer unchanged", () => {
        expect(closeViewer(CLOSED_VIEWER)).toBe(CLOSED_VIEWER);
    });
});
