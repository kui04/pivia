import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
    build: {
        // Keep this in sync with the target in tsconfig.app.json.
        target: "es2024",
    },
    plugins: [react()],
    resolve: {
        alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
            "@components": fileURLToPath(new URL("./src/components", import.meta.url)),
        },
    },
    worker: {
        // Shiki splits language grammars into dynamic ES chunks inside CodeBlock/highlight/worker.ts.
        format: "es",
    },
});
