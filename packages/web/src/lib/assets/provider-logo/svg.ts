/**
 * First path data fragment of models.dev's fallback sparkle icon.
 *
 * The endpoint returns this icon with HTTP 200 for an unknown provider, so the response body must
 * be checked before a logo is accepted.
 */
const MODELS_DEV_PLACEHOLDER_PATH = "M9.8132 15.9038L9 18.75L8.1868 15.9038";

/** Returns true when the SVG is models.dev's unknown-provider placeholder sparkle. */
export function isPlaceholderProviderSvg(svgText: string): boolean {
    return svgText.includes(MODELS_DEV_PLACEHOLDER_PATH);
}

/** Converts SVG text into a base64 data URL for CSS `mask-image`. */
export function svgToMaskDataUrl(svgText: string): string {
    const bytes = new TextEncoder().encode(svgText);
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
    }
    return `data:image/svg+xml;base64,${btoa(chunks.join(""))}`;
}
