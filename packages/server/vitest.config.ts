import { defineConfig } from "vitest/config";

/**
 * Resolve `@pivia/protocol` through its TypeScript source.
 *
 * The protocol exports its source under the `@pivia/source` condition and its build under `default`.
 * `tsconfig.json` already selects the source for the compiler, so tests must read the same files;
 * resolving through `dist` would test a build artifact and need a build before every test run.
 *
 * `resolve.conditions` only reaches the client environment, and a Node test resolves through the
 * server environment, so the condition is declared on `ssr`.
 */
export default defineConfig({
    ssr: {
        resolve: {
            conditions: ["@pivia/source"],
        },
    },
});
