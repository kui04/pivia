# Web

Web code lives in `packages/web`. Component rules live in [components.md](components.md), and Zustand rules live in [zustand.md](zustand.md).

## Directory Layout and Dependency Direction

Dependencies flow strictly downward: `app -> features -> core -> shared`. ESLint enforces these boundaries automatically.

- `src/main.tsx`: thin entry point that loads global styles, starts browser/PWA runtime hooks, and mounts `AppProviders` with `RouterProvider`.
- `src/app/`: application assembly layer — root shell (`App.tsx`), router (`router.tsx`), core infrastructure services (`services.ts`), root provider (`providers.tsx`), and optional cross-feature composition `hooks/`.
- `src/features/<domain>/`: self-contained feature modules (`components/`, `context/`, `hooks/`, `store/`, `index.ts`).
    - Features must not import from `app/` or from other features. Feature components connect to their own feature store through `context/` hooks, while `app/` coordinates cross-feature interactions via narrow Provider callbacks and hook composition.
    - `src/features/<domain>/store/` must stay free of React, UI components, and CSS imports so domain logic runs directly in Node unit tests.
    - `src/app/services.ts` stays decoupled from feature stores and receives runtime bindings through narrow late-bound ports (`bindConnection`, `bindPinnedSessions`).
- `src/core/`: application infrastructure (`api/`, `cache/`, `pwa/`, `logger.ts`, `storage.ts`, `toast.ts`). Must not import from `app/` or `features/`, and stays free of React hooks.
- `src/shared/`: domain-agnostic primitives (`components/`, `hooks/`, `styles/`, `utils/`). Must not import from `app/`, `core/`, or `features/`.
- `src/test/`: Node unit-test helpers, kept free of CSS, React components, and browser-only imports.

Create `hooks/` folders on demand when files exist:

- Put reusable, domain-agnostic hooks in `src/shared/hooks/`. Keep hooks tied to one primitive component inside `src/shared/components/<Name>/`.
- Put domain hooks shared across components of one feature in `src/features/<domain>/hooks/`. Keep Provider accessor hooks (`useXxxStore`, `useXxxActions`) inside `context/`, and keep single-component hooks inside that component folder until reused.
- Put hooks that combine multiple features or router state in `src/app/hooks/`.

## Module Entry Points and Aliases

- Use `@/` for `src/` and `@components` / `@components/*` for `src/shared/components/`.
- Every component folder owns an `index.ts` barrel (`shared/components/<Name>/` and feature `components/<Name>/`). Import the folder (`@components/Icon`, `../IconButton`), never its implementation file (except JS-only sub-entries explicitly kept separate for Node tests).
- `shared/components/index.ts` forwards every folder with `export *`, so the aggregate barrel lists no symbols.
- Keep each component and feature `index.ts` at the minimum public API: the public components, providers, hooks, types, and value constructors callers must name. Internal helpers and third-party re-exports stay unexported.

## Styles and CSS Nesting

- Use tokens from `packages/web/src/shared/styles/token.css` instead of raw values; ask before adding tokens or raw values.
- Colors use `light-dark()` with `color-scheme`, overridden by `data-theme="light" | "dark"` on `<html>`.
- `global.css` sets `font-synthesis: none`, so every weight and style used must be covered by the active variable font face.
- CSS Modules use native nesting with three rules:
    - **Nest by DOM containment**: nest `.child` under `.parent` only when markup proves containment; never nest siblings or portaled elements. Keep declaration order so nesting never breaks the cascade.
    - **Protect specificity**: keep classes passed via `className` and modifier presets at top level (`(0,1,0)`). For a public `className` accepted by a component, wrap ancestors with `:where()` so nesting adds zero specificity.
    - **Header tree sketch**: start every `*.module.css` file with an ASCII nesting tree (`├─`, `└─`, `│`), updated whenever nesting changes.

## Viewport and Keyboard

- `packages/web/src/core/pwa/viewport.ts` writes `--vv-height`, `--vv-offset-top`, `--kb-inset`, and `data-keyboard-open="true"` on `<html>`.
- Full-viewport views use `--kb-inset` for bottom actions and scroll clearance. Never combine `--kb-inset` with `--vv-height` on the same layout, or the keyboard inset applies twice.

## Storybook and Testing

- Stories live beside components as `*.stories.tsx`. `@storybook/addon-a11y` enforces `test: "error"`.
- Node unit-test helpers in `packages/web/src/test/` must stay free of CSS, React components, and browser-only imports.
- Node tests pass `createMemoryStateStorage()` from `packages/web/src/core/storage.ts` through a store's `storage` option, because Node has no `localStorage` and injection avoids stubbing `globalThis`.

## Routing, Cache, PWA, and Toasts

- Create `createHashRouter` once at module load in `packages/web/src/app/router.tsx`, never in React state. Keep route modules thin: handle layout composition, guards, and lazy loading in the router layer while keeping domain logic in `features/`.
- Stores accept narrow cache interfaces (`SessionCache`, `CatalogCache`, `ClearableCache`). Sign-out, `401` responses, and `markUnauthorized()` must trigger `cache.clearAll()`.
- PWA lifecycle logic (service worker registration, update prompts, viewport metrics) belongs in `packages/web/src/core/pwa/`, never scattered across feature components.
- `packages/web/src/app/providers.tsx` mounts the single `ToastProvider` backed by `packages/web/src/core/toast.ts`. Never mount a second provider; report errors and warnings through `showError` and `showWarning`.
