# AGENTS.md

## Environment

- Run project commands inside `devenv shell` or with direnv loaded (`node`, `pnpm`, Playwright browsers, and git hooks live there).
- Pin `playwright` in `packages/web/package.json` to the exact `playwright-driver` version from nixpkgs so Chromium revisions match inside `devenv shell`.

## Guides

- Before changing `packages/protocol`, read `docs/protocol/index.md`.
- Before changing `packages/server`, read `docs/server/index.md`.
- Before changing `packages/web`, read `docs/web/index.md`.

## Types

- Derive Pi types from the Pi SDK first; import them from `@earendil-works/*` instead of restating SDK shapes in `packages/protocol`.

## Logging

- `packages/server`: log through `createLogger` (pino) in `packages/server/src/logger.ts`; it writes to `stderr`, pretty-prints on a terminal, and leaves `stdout` free for a CLI.
- `packages/web`: log through `Logger` (consola) in `packages/web/src/core/logger.ts`.

## Rust workspace

- `pie_web` builds only for `wasm32-unknown-unknown`; keep it out of host commands with `--exclude pie_web`.
- The gates are `cargo check --workspace --exclude pie_web`, `cargo check -p pie_protocol -p pie_client --target wasm32-unknown-unknown --all-targets`, `cargo check -p pie_web --target wasm32-unknown-unknown`, and `cargo test --workspace --exclude pie_web`.

## Checks

- Run `prek run -a` before handing work back (runs `clippy`, `clippy-wasm`, `deadnix`, `eslint`, `nixfmt`, `prettier`, `rustfmt`, and `statix`).
- `clippy-wasm` checks `pie_protocol`, `pie_client`, and `pie_web` on `wasm32-unknown-unknown`; one cargo invocation targets one platform, so the native `clippy` hook cannot cover the wasm shell.
- `devenv test` runs the TypeScript checks plus the dual-target cargo gates from `enterTest`.

## Commits and Docs

- Write commit messages in conventional commits format, all lowercase, in English. Use an unordered list when the body exceeds one line. Keep the whole repository in English.
- Never cite untracked, deleted, or temporary files (such as scratchpads or deleted plans) in comments, docstrings, or commit messages.
- Update documentation, code comments, and references when code changes, and remove obsolete references promptly.
