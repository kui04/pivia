# Web

Web code lives in `packages/web`. Component rules live in [components.md](components.md), and Zustand rules live in [zustand.md](zustand.md).

## Module Entry Points

- Every component folder owns an `index.ts` barrel (`components/<Name>/` and feature `components/<Name>/`). Import the folder (`@components/Icon`, `../IconButton`), never its implementation file.

## Styles and CSS Nesting

- Use tokens from `packages/web/src/styles/token.css` instead of raw values; ask before adding tokens or raw values.
- Colors use `light-dark()` with `color-scheme`, overridden by `data-theme="light" | "dark"` on `<html>`.
- `global.css` sets `font-synthesis: none`, so every weight and style used must be covered by the active variable font face.
- CSS Modules use native nesting with three rules:
    - **Nest by DOM containment**: nest `.child` under `.parent` only when markup proves containment; never nest siblings or portaled elements. Keep declaration order so nesting never breaks the cascade.
    - **Protect specificity**: keep classes passed via `className` and modifier presets at top level (`(0,1,0)`). For a public `className` accepted by a component, wrap ancestors with `:where()` so nesting adds zero specificity.
    - **Header tree sketch**: start every `*.module.css` file with an ASCII nesting tree (`├─`, `└─`, `│`), updated whenever nesting changes (see [ScrollArea.module.css](../packages/web/src/components/ScrollArea/ScrollArea.module.css)).

## Viewport and Keyboard

- `packages/web/src/main.tsx` writes `--vv-height`, `--vv-offset-top`, `--kb-inset`, and `data-keyboard-open="true"` on `<html>`.
- Pages use `--kb-inset` for bottom actions and scroll clearance. Never combine `--kb-inset` with `--vv-height` on the same layout, or the keyboard inset applies twice.

## Storybook and Testing

- Stories live beside components as `*.stories.tsx`. `@storybook/addon-a11y` enforces `test: "error"`.
- Node unit-test helpers in `packages/web/src/test/` must stay free of CSS, React components, and browser-only imports. Call `local-storage.ts` from module scope or `beforeEach`, never from `vi.hoisted`.

## Routing, Cache, and Toasts

- Create `createBrowserRouter` once at module load in `packages/web/src/router.tsx`, never in React state.
- Stores accept narrow cache interfaces (`SessionCache`, `WorkspaceCatalogCache`, `ClearableCache`). Sign-out, `401` responses, and `markUnauthorized()` must trigger `appCache.clearAll()`.
- `packages/web/src/main.tsx` mounts the single `ToastProvider` backed by `packages/web/src/lib/toast.ts`. Never mount a second provider; report errors and warnings through `showError` and `showWarning`.
