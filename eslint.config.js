import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import jsxA11y from "eslint-plugin-jsx-a11y";
import perfectionist from "eslint-plugin-perfectionist";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

// Each package owns its tsconfig.json. projectService finds the nearest one for every file, so this
// root config needs no list of projects.
export default defineConfig(
    { ignores: ["**/dist", "**/node_modules", "**/storybook-static", ".devenv", ".direnv"] },
    {
        files: ["**/*.{js,mjs,cjs}"],
        extends: [js.configs.recommended],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: globals.node,
        },
    },
    {
        files: ["packages/**/*.{ts,tsx}"],
        extends: [
            js.configs.recommended,
            ...tseslint.configs.recommendedTypeChecked,
            perfectionist.configs["recommended-alphabetical"],
        ],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
            "@typescript-eslint/no-deprecated": "error",
            "@typescript-eslint/no-unnecessary-condition": "error",
            "@typescript-eslint/no-unnecessary-type-parameters": "error",
            "@typescript-eslint/no-unsafe-class-instance-assignment": "error",
            // `_name` marks a value that exists only to be dropped, as in a rest destructuring.
            "@typescript-eslint/no-unused-vars": ["error", { varsIgnorePattern: "^_" }],
            "@typescript-eslint/return-await": ["error", "error-handling-correctness-only"],
            // A `default` clause already documents that every member of the union is handled.
            "@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
            // `x == null` is the one comparison that reads better than two checks.
            eqeqeq: ["error", "always", { null: "ignore" }],
            "no-console": "error",
            // The preset only treats ^@/ as internal. Add the @components alias.
            "perfectionist/sort-imports": [
                "error",
                {
                    type: "alphabetical",
                    order: "asc",
                    internalPattern: ["^@/.+", "^@components/.+"],
                },
            ],
        },
    },
    {
        // The web app runs in the browser. React Hooks checks effect dependencies and the refresh
        // plugin keeps the module graph compatible with Vite's fast refresh boundary.
        files: ["packages/web/src/**/*.{ts,tsx}"],
        extends: [
            js.configs.recommended,
            ...tseslint.configs.recommendedTypeChecked,
            reactHooks.configs.flat.recommended,
            reactRefresh.configs.vite,
        ],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: globals.browser,
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            // A missing dependency ships a stale closure, so it must fail the run, not warn.
            "react-hooks/exhaustive-deps": "error",
        },
    },
    {
        // The Storybook a11y addon only checks stories; this covers every rendered component.
        files: ["packages/web/src/**/*.tsx"],
        extends: [jsxA11y.flatConfigs.recommended],
    },
    {
        // Story files export metadata and stories, providers colocate Context/Provider with hooks,
        // and main.tsx only mounts the root tree.
        files: [
            "packages/web/src/**/*.stories.tsx",
            "packages/web/src/app/providers.tsx",
            "packages/web/src/features/*/context/*.tsx",
            "packages/web/src/main.tsx",
        ],
        rules: {
            "react-refresh/only-export-components": "off",
        },
    },
    {
        // Enforce unidirectional architecture: app -> features -> core -> shared.
        files: ["packages/web/src/shared/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/app", "@/app/*", "@/core", "@/core/*", "@/features", "@/features/*"],
                            message:
                                "shared/ must stay domain-agnostic and cannot import from app/, core/, or features/.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["packages/web/src/core/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/app", "@/app/*", "@/features", "@/features/*"],
                            message: "core/ is shared infrastructure and cannot import from app/ or features/.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["packages/web/src/features/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/app", "@/app/*", "@/features", "@/features/*"],
                            message:
                                "features/ cannot import from app/ or other features/. Use relative imports within the same feature and wire cross-feature reactions in app/.",
                        },
                    ],
                },
            ],
        },
    },
    {
        // Domain store modules run in Node unit tests and must stay free of React, UI, and CSS.
        files: ["packages/web/src/features/*/{model,store}/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/app", "@/app/*", "@/features", "@/features/*"],
                            message:
                                "features/*/store/ cannot import from app/ or other features/. Inject narrow ports and wire cross-feature reactions in app/.",
                        },
                        {
                            group: [
                                "react",
                                "react/*",
                                "react-dom",
                                "react-dom/*",
                                "@components",
                                "@components/*",
                                "*.css",
                            ],
                            message:
                                "features/*/store/ and features/*/model/ must stay free of React, UI components, and CSS imports.",
                        },
                    ],
                },
            ],
        },
    },
    {
        // Vite, Vitest and Storybook configuration run in Node.
        files: ["packages/web/vite.config.ts", "packages/web/vitest.config.ts", "packages/web/.storybook/**/*.ts"],
        extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: globals.node,
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
    },
    prettier,
);
