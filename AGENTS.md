# AGENTS.md

## Environment

- Run project commands inside `devenv shell` or with direnv loaded (`node`, `pnpm`, Playwright browsers, and git hooks live there).
- Keep `typescript` pinned to the range `typescript-eslint` accepts (`~6.0.3` for `typescript-eslint` 8.x). Run `pnpm peers check` before raising it.
- Pin `playwright` in `packages/web/package.json` to the exact `playwright-driver` version from nixpkgs so Chromium revisions match inside `devenv shell`.

## Package Boundaries

- Organize `packages/protocol/src` and `packages/server/src` by domain, and colocate unit/route tests beside their source file as `*.test.ts`.
- Define HTTP and WebSocket paths, methods, auth visibility, and param/query codecs once in `packages/protocol/src/endpoints/` (`HTTP_ENDPOINTS`, `WS_ENDPOINTS`), and consume them from `packages/server` and `packages/web`.
- Import SDK types directly in each package and derive protocol wire types with `StrictOmit` and `PatchOf`.

## Guides

- Before changing frontend code, read `docs/frontend.md`.
- Before changing UI or a component, read `docs/components.md`.
- Before adding or refactoring Zustand stores, read `docs/zustand.md`.
- Before changing real-time sync primitives or adding a synchronized stream, read `docs/versioned_incremental_sync.md`.

## Logging

- `packages/server`: log through the server logger module (`stderr`).
- `packages/web`: log through `Log` in `packages/web/src/lib/log.ts`.

## Checks

- Run `prek run -a` before handing work back (runs `deadnix`, `eslint`, `nixfmt`, `prettier`, and `statix`).
- Run Storybook browser tests (`pnpm test:storybook`) alone: each worker loads the full Storybook preview, so do not run them beside the Storybook dev server or `prek run -a`.

## Commits and Docs

- Write commit messages in conventional commits format, all lowercase, in English. Use an unordered list when the body exceeds one line. Keep the whole repository in English.
- Never cite untracked, deleted, or temporary files (such as scratchpads or deleted plans) in comments, docstrings, or commit messages.
- Update documentation, code comments, and references when code changes, and remove obsolete references promptly.
