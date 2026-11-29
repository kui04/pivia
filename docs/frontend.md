# Frontend

Frontend code lives in `packages/web`. Component rules live in [components.md](components.md), and Zustand rules live in [zustand.md](zustand.md).

## Module Entry Points

- Every component folder owns an `index.ts` barrel (`components/<Name>/` and feature `components/<Name>/`). Import the folder (`@components/Icon`, `../IconButton`), never its implementation file.
- App-wide public barrels are `@components`, `@/hooks`, `@/lib`, and `@/stores`. Subsystem barrels are `@/lib/cache`, `@/lib/indexeddb`, `@/lib/assets/provider-logo`, `@/lib/sync`, and `@/lib/transport`. Do not add a `pages/index.ts` aggregate; keep routes explicit in `packages/web/src/router.tsx`.
- `@/stores` is the composition root only; import domain factories and types from `@/stores/auth`, `@/stores/session`, or `@/stores/workspace`.
- Keep a deep import only when a barrel would pull browser-only assets into a Node unit test (currently `Toast/useToast`, `CodeBlock/highlight`, `SplitPane/tree`, and `SplitPane/dnd`). Move generic helpers to `@/lib` before widening a barrel.

## Styles and CSS Nesting

- Use tokens from `packages/web/src/styles/token.css` instead of raw values; ask before adding tokens or raw values.
- `--color-outline-control` gives the 3:1 boundary for interactive controls; `--color-outline` stays a decorative separator.
- `--color-tertiary` is the single purple accent (skill/extension headers, non-failed `!!` borders, sidebar `needs-input` dot, >70% context warning). Keep it out of error roles.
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

- Stories live beside components as `*.stories.tsx`. `@storybook/addon-a11y` enforces `test: "error"` (opt out with `parameters: { a11y: { test: "todo" } }`).
- Node unit-test helpers in `packages/web/src/test/` must stay free of CSS, React components, and browser-only imports. Call `local-storage.ts` from module scope or `beforeEach`, never from `vi.hoisted`.
- Stop the Storybook dev server before running `pnpm test:storybook` so Chromium workers do not contend for memory.

## Routing, Cache, and Toasts

- Create `createBrowserRouter` once at module load in `packages/web/src/router.tsx`, never in React state.
- Stores accept narrow cache interfaces (`SessionCache`, `WorkspaceCatalogCache`, `ClearableCache`). Sign-out, `401` responses, and `markUnauthorized()` must trigger `appCache.clearAll()`.
- `packages/web/src/main.tsx` mounts the single `ToastProvider` backed by `packages/web/src/lib/toast.ts`. Never mount a second provider; report errors and warnings through `showError` and `showWarning`.

## IndexedDB

- `@/lib/indexeddb` is the thin `idb` adapter: database definitions, typed transactions, lazy opening, and memory fallback. It holds no domain types. `@/lib/cache` (auth-scoped session transcripts and catalog) and `@/lib/assets/provider-logo` (public provider SVGs) are its consumers.
- The `@/lib/indexeddb` barrel exposes `LazyDatabase`, `createLazyDatabase`, and the error classifiers. Session transactions go through `LazyDatabase.run(...)`, whose `completed` / `memory` outcome separates a real result from the memory fallback; catalog and provider-logo single-store operations use `LazyDatabase.open()` with the idb shortcut methods. `openIndexedDb`, `runTransaction`, `clearDatabase`, `closeDatabase`, and `isDatabaseClosed` are subsystem internals; tests import them from `@/lib/indexeddb/database`.
- `idb` reads the browser `indexedDB` and `IDBKeyRange` globals. Unit tests install a fresh `fake-indexeddb` factory through `installFakeIndexedDb()` in `packages/web/src/test/idb.ts`; do not add factory injection options to the cache constructors.
- Each cache domain lives under `packages/web/src/lib/cache/<domain>/` and owns its contracts, database definition, parsers and factory. `packages/web/src/lib/cache/index.ts` exports only the composition and narrow contracts.
- `AppCache.clearAll()` clears the auth-scoped cache, including a temporary connection when the lazy handle was never opened; never skip it on sign-out or `401`. The public logo database survives sign-out. Use `AppCache.getStatus()` to read the active backend and fallback reason.
- Never cache a session whose `entriesVersion` is `null` (unmigrated v1/v2): its entry ids change on every read. The session cache requires the header first and a non-empty transcript; delete with `delete()`, not an empty replace.
- The provider logo cache stores raw SVG text; the UI converts it through `svgToMaskDataUrl` for CSS masks.

## Workspace and Transcript Invariants

- **Extension prompts**: only the focused pane opens the `ExtensionUiPrompt` modal and writes `document.title`, so split layouts never stack modal backdrops.
- **No direct entry-tree walks**: components consume projected models from `projectSessionTranscript` and `createTranscriptRowBuilder` (`@/stores/session`). Keep `buildTranscript` for one-shot tests and non-mounted callers.
- **Row builder identity**: pass the exact same projected entry array reference across streamed tokens so settled rows keep object identity and skip re-renders.
- **Tool display split**: `transcript.ts` carries raw `toolName` and `toolKind`; display labels and icons live in `ToolCallBlock/toolDisplay.ts`.
- **Timing exclusivity**: `TranscriptTiming` is a discriminated union (`static` vs `since`) so live elapsed time is never added to a snapshot duration twice.
- **Virtualization layout**: each mounted transcript row uses a `.row` wrapper to own inter-row gap and top inset because `virtua` measures the item content box. Off-screen rows are absent from the DOM (expected limits for browser find-in-page, Tab order, and assistive tech).
- **Session stats privacy**: `SessionStatsDialog` must never display the server session file path.
