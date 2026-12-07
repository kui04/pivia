import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defaultClientConditions, defineConfig } from "vite";
import { VitePWA as pwa } from "vite-plugin-pwa";

const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);

export default defineConfig({
    base: basePath,
    build: {
        // Keep this in sync with the target in tsconfig.app.json.
        target: "es2024",
    },
    plugins: [
        react(),
        pwa({
            base: basePath,
            disable: Boolean(process.env.VITEST),
            includeAssets: ["apple-touch-icon.png", "icon.svg"],
            manifest: {
                background_color: "#181818",
                description: "Remote web client for Pi coding agent sessions.",
                display: "standalone",
                icons: [
                    {
                        purpose: "any",
                        sizes: "192x192",
                        src: "pwa-192x192.png",
                        type: "image/png",
                    },
                    {
                        purpose: "any",
                        sizes: "512x512",
                        src: "pwa-512x512.png",
                        type: "image/png",
                    },
                    {
                        purpose: "maskable",
                        sizes: "512x512",
                        src: "pwa-maskable-512x512.png",
                        type: "image/png",
                    },
                    {
                        purpose: "any",
                        sizes: "any",
                        src: "icon.svg",
                        type: "image/svg+xml",
                    },
                ],
                id: basePath,
                name: "Pivia",
                scope: basePath,
                short_name: "Pivia",
                start_url: basePath,
                theme_color: "#181818",
            },
            registerType: "prompt",
            scope: basePath,
            workbox: {
                cleanupOutdatedCaches: true,
                // Precache only the core shell and UI fonts (manifest and icons are added by
                // vite-plugin-pwa automatically); Shiki grammars and KaTeX fonts cache on demand.
                globPatterns: [
                    "index.html",
                    "assets/index-*.{js,css}",
                    "assets/worker-*.js",
                    "assets/{google-sans,jetbrains-mono,newsreader}-*.woff2",
                ],
                navigateFallback: "index.html",
                navigateFallbackDenylist: [/^\/api\//],
                runtimeCaching: [
                    {
                        handler: "CacheFirst",
                        options: {
                            cacheableResponse: {
                                statuses: [0, 200],
                            },
                            cacheName: "pivia-lazy-assets",
                            expiration: {
                                maxAgeSeconds: 60 * 60 * 24 * 30,
                                maxEntries: 250,
                            },
                        },
                        urlPattern: ({ sameOrigin, url }) => sameOrigin && url.pathname.includes("/assets/"),
                    },
                ],
            },
        }),
    ],
    resolve: {
        alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
            "@components": fileURLToPath(new URL("./src/shared/components", import.meta.url)),
        },
        conditions: ["@pivia/source", ...defaultClientConditions],
    },
    worker: {
        // Shiki splits language grammars into dynamic ES chunks inside CodeBlock/highlight/worker.ts.
        format: "es",
    },
});

/** Ensure Vite's base path always starts and ends with `/` so SW scope and manifest URLs stay aligned. */
function normalizeBasePath(raw: string | undefined): string {
    const trimmed = raw?.trim() ?? "";
    if (trimmed === "" || trimmed === "/") {
        return "/";
    }
    const withoutSlashes = trimmed.replace(/^\/+|\/+$/g, "");
    return `/${withoutSlashes}/`;
}
