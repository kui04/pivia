import { describe, expect, it } from "vitest";

import { isPlaceholderProviderSvg, svgToMaskDataUrl } from "./svg";

const PLACEHOLDER_PATH = "M9.8132 15.9038L9 18.75L8.1868 15.9038";
const OPENAI_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';

describe("isPlaceholderProviderSvg", () => {
    it("detects the models.dev sparkle placeholder", () => {
        expect(isPlaceholderProviderSvg(`<svg><path d="${PLACEHOLDER_PATH}" /></svg>`)).toBe(true);
        expect(isPlaceholderProviderSvg(OPENAI_SVG)).toBe(false);
    });
});

describe("svgToMaskDataUrl", () => {
    it("encodes non-Latin1 SVG text", () => {
        const svg = '<svg viewBox="0 0 24 24"><text>日本語</text></svg>';
        const dataUrl = svgToMaskDataUrl(svg);
        expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);

        const base64 = dataUrl.slice("data:image/svg+xml;base64,".length);
        const decoded = new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
        expect(decoded).toBe(svg);
    });
});
