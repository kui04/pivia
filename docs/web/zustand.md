# Zustand State Management

Guidelines for client state management with Zustand v5, React 19, and strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`).

## 1. Where State Belongs

| State kind                     | Owner                                          | Examples                                                                |
| ------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------- |
| Local, ephemeral UI state      | React `useState` / `useReducer`                | Dialog open flag, hover state, input focus, draft form fields           |
| Navigable route state          | Router URL params / search params              | Active entity ID, route path, query parameters                          |
| Shared client or domain state  | Vanilla Zustand store                          | Auth and connection state, shared lists and filters, user preferences   |
| Dynamic multi-instance streams | Pooled vanilla sub-stores (registry/flyweight) | Concurrent live streams, per-document or per-panel high-frequency state |
| Mutable runtime handles        | Closures or controllers outside reactive state | Sockets, timers, `AbortController`, operation counters                  |

- Do not store class instances, sockets, timers, `AbortController`, or cheaply derived projections in reactive Zustand fields.

## 2. Store Organization and Design Patterns

- **Domain-scoped vanilla factories (`createStore` from `zustand/vanilla`)**:
    - Give each domain a factory function (`createXxxStore(options)`) that pairs a pure-data vanilla `StoreApi` (`store`) with an external `actions` object (`return { actions, store }`), typed as `XxxStore = ReturnType<typeof createXxxStore>`.
    - Keep domain store modules free of React imports, UI components, CSS imports, cross-store imports, and module-load side effects so domain logic runs directly in Node unit tests.
    - Inject narrow port interfaces (for network clients, caches, or `StateStorage`) instead of concrete implementations.
- **Store Boundaries (Split vs Merge)**:
    - Draw one store per cohesive domain along four axes: **lifecycle** (app-wide `ConnectionStore` vs host-scoped `WorkspaceStore` vs per-session `SessionStore`), **update frequency** (high-frequency streaming isolated in `SessionPool`, low-frequency summaries in `SessionPoolIndexStore`), **persistence strategy** (`localStorage` preferences vs IndexedDB caches vs memory-only state), and **single write ownership**.
    - If two stores only react at coarse lifecycle transitions (connect, disconnect, host switch, session replace), keep them separate. If they frequently mirror or mutate the same fields back and forth, merge them into one store (and use slices if the file grows large).
- **Standalone Non-React Runtime + Thin Feature Context Shells**:
    - Long-lived infrastructure (`PiviaClient`, `AppCache`) and singleton domain stores (`ConnectionStore`, `WorkspaceStore`, `SessionPool`) are created and coordinated outside React in `src/app/runtime.ts` (`createAppRuntime` / lazy `getAppRuntime()`).
    - `createAppRuntime()` wires transport streams (`subscribeSocketStatus`, `subscribeSocketHandshakeFailure`, `subscribeCatalog`, `subscribeSession`) and reacts to `ConnectionStore` host-boundary transitions directly via `connection.store.subscribe(...)` (activating/resetting `WorkspaceStore` and `SessionPool` and clearing `AppCache` on disconnect), eliminating React `useEffect` transport bindings and late-binding `StrictMode` workarounds.
    - `AppProviders` (`src/app/providers.tsx`) exposes the runtime via `AppRuntimeContext` (`useAppRuntime()`, internal to `src/app/`) and renders React 19 feature Contexts directly (`<ConnectionContext value={...}>`, `<WorkspaceContext value={...}>`, `<SessionPoolContext value={...}>`) once at the root—no wrapper Provider components needed.
    - **Panel / Session tier (`SessionProvider`)** remains lifecycle-scoped per split panel: it binds a single `SessionStore` from `SessionPool` to a panel subtree and reports panel visibility via ref-counted `pool.retainVisibility(sessionId)` inside `useEffect` (reading the store via `useStore(pool.index, () => pool.getStore(sessionId))` so `attach` never runs during render). Background sessions that are busy or hold pending UI stay alive in `SessionPool` until idle/detached or host disposal.
    - **Local UI tier**: component `useState` / `useReducer`, or a local Provider scoped to one dialog or panel.
- **High-Cohesion `store/` + `context/` and Non-Props-First Feature Components**:
    - Keep `features/<domain>/store/` pure TypeScript (no React, UI, or CSS) so Node unit tests run directly.
    - Colocate `features/<domain>/context/` with a React 19 `XxxContext` (rendered directly as `<XxxContext value={...}>`), `useXxxStore(selector)`, and `useXxxActions()` (and `useXxxStoreApi()` only when an imperative `subscribe` is required, such as `startViewTransition` in `App.tsx`). Keep the Context value reference stable (`{ actions, store }`) so updates only notify matching `useXxxStore` selectors.
    - Storybook stories and component tests wrap feature components directly in `<XxxContext value={mockStore}>` (or `<SessionProvider store={mockStore}>`) without transport, global singletons, or upstream providers.
    - Feature components (`features/<domain>/components/`) read and update their own feature store directly through `context/` hooks instead of prop-drilling store fields and actions from `app/`. Reserve props on feature components for:
        1. Cross-feature values or callbacks injected by `app/` containers.
        2. List item data or IDs when rendering collections.
        3. Composition and styling (`children`, slots, `className`).
    - `shared/components/` remain 100% prop-driven.
- **Cross-Feature Communication**:
    - Keep ESLint strict feature isolation (`features/` never import from `app/` or other features).
    - Use two cross-boundary patterns:
        1. **Non-React runtime coordination in `src/app/runtime.ts`**: read `store.getState()` directly from infrastructure callbacks and coordinate host-lifecycle reactions via `store.subscribe(...)`.
        2. **UI-layer composition in `app/`**: read multiple feature hooks inside `app/` pages/containers (inside `AppProviders`) to combine cross-feature views and actions without duplicating state across stores.
- **Pooled Vanilla Sub-Stores (Flyweight / Registry)**:
    - Do not place high-frequency, multi-instance streaming entities in one root store object.
    - Give each active instance its own vanilla `StoreApi` inside a registry so updates to one instance notify only subscribers of that instance.
    - Expose a small reactive index store on the registry when other views need lightweight cross-instance summaries (such as active or busy IDs).
- **Functional Core / Imperative Shell**:
    - Keep pure state transitions in a dedicated reducer or model module (`(state, event) => nextState`) with no Zustand or I/O imports.
    - Keep store files thin: wire middleware, hold reactive state, and delegate complex async coordination (single-flight deduplication, cancellation, latest-wins guards) to small helpers outside reactive state.
- **When to Use Slices**:
    - Use `StateCreator<FullStore, Mutators, [], Slice>` only when one cohesive domain store grows large enough to split internally while sharing one lifecycle and one `persist` key. Do not merge unrelated domains with different persistence rules or update frequencies into one store.

## 3. TypeScript and Store Shape (v5)

- **Curried creation**: Always use `createStore<MyState>()(...)` (or `create<MyState>()(...)` if a standalone hook store is needed) so middleware types compose cleanly.
- **Inferred store types**: Name the factory return `{ actions, store }` as `XxxStore = ReturnType<typeof createXxxStore>`. Prefer `ReturnType` over hand-writing nested middleware mutator tuples when a store is not split into slices.
- **Pure-data `store` + external `actions`**:
    - Mark state fields `readonly`. Keep only serializable/reactive data inside `createStore<XxxState>()(...)` and expose imperative methods on a sibling `actions` object (`{ actions, store }`).
    - Because `actions` lives outside reactive state, it has a permanently stable reference without calling `useStore`, `persist` never encounters functions, and `store.setState(store.getInitialState(), true)` resets cleanly.
    - Name actions after domain events (`applySnapshot`, `resetConnectionState`), not generic setters (`setData`).
- **Immutability and reference stability**:
    - Return the previous `state` reference unchanged from `set((state) => ...)` on a no-op so subscribers do not fire.
    - If a store holds a `Map` or `Set`, construct a new `Map` or `Set` on update so `Object.is` detects the change. Prefer `readonly` arrays or records for small collections.
    - Reset data fields with `set(initialState)` (preserving `actions`), or replace the full store in tests with `store.setState(store.getInitialState(), true)`. In v5, `replace: true` requires a complete state object.

## 4. Selectors and Render Performance

Zustand v5 uses `useSyncExternalStore` and compares selector outputs with `Object.is`.

- **Never subscribe to the whole store**: Always pass a selector to `useStore(store, selector)`.
- **Focused selectors**: Pass narrow selectors to `useXxxStore(selector)` inside feature components and `app/` containers, and extract shared selector functions only when reused across multiple views.
- **Atomic selectors and `useShallow`**:
    - Select single primitives or stable object references directly (no `useShallow` needed).
    - Wrap any selector that returns a new object, array, `Set`, or `Map` with `useShallow` from `zustand/react/shallow`. Unwrapped object selectors cause an infinite re-render loop in Zustand v5 with React 19 (v5 removed the second equality-function argument on hook calls).
    - For non-React subscriptions via `subscribeWithSelector`, pass `shallow` from `zustand/vanilla/shallow` as the `equalityFn` option when selecting derived tuples or objects.
- **Keep selectors O(1)**: Select raw immutable inputs from the store. Run heavy projections (filtering, grouping, view-model building) in `useMemo` or dedicated pure builders.
- **Non-reactive reads**: Use `store.getState()` inside event handlers, effects, router loaders, and non-React coordinators.

## 5. Side Effects, Middleware, PWA Persistence, and Testing

- **External subscriptions**: Use `subscribeWithSelector` (`zustand/middleware`) when coordinators or effects watch one slice instead of every update. Always unsubscribe in `dispose()` or effect cleanup.
- **Async race guards**: Guard superseded async work with a generation counter and `AbortController` kept in closure scope outside reactive store state.
- **Middleware order** (outer to inner): `devtools` (dev only, named per store) -> `persist` -> `subscribeWithSelector` -> (`immer`, if used) -> state creator.
- **`persist` v5 and PWA rules**:
    - Always pass `partialize` so only durable client preferences or history persist. Never persist transient sync state, server caches, sockets, or `actions`.
    - Validate persisted data in `merge` / `migrate` as untrusted `unknown` input, and bump `version` whenever persisted shapes change so PWA updates never break existing clients.
    - Wrap browser storage in a fault-tolerant `StateStorage` adapter (`core/storage.ts`), because `localStorage` throws when storage is denied or quota is exceeded; fall back to in-memory state on failure.
    - Use `localStorage` for small synchronous preferences and IndexedDB (via `core/cache/` or an async `StateStorage`) for large or offline datasets; track async hydration with `onRehydrateStorage` or `store.persist.hasHydrated()` to avoid UI flashes.
    - In v5, `persist` does not write initial state on store creation; writes happen only after a state update.
    - Use a distinct storage key and `version` per persisted domain store.
- **Testing**:
    - Node unit tests call domain factories (`createXxxStore`, `createSessionPool`) or `createAppRuntime` with an in-memory `StateStorage` and fake clients, then call `dispose()` in cleanup.
    - Component tests and stories pass props directly to `shared/components/`, wrap feature components in `<XxxContext value={mockStore}>` (or `<SessionProvider store={mockStore}>`), and wrap `app/` containers in `AppProviders` with an isolated `AppRuntime`.

## 6. Anti-Patterns

| Avoid                                                 | Use instead                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| `useStore(store)` without a selector                  | Atomic selector hook or `useShallow`                                          |
| `useStore(store, (s) => ({ a: s.a, b: s.b }))`        | Wrap with `useShallow(...)` or split into atomic hooks                        |
| Putting all high-frequency streams in one root store  | Pooled per-instance vanilla `StoreApi`s in a registry                         |
| Wiring transport/WebSocket subscriptions in Providers | Coordinate singleton stores and transport in `src/app/runtime.ts`             |
| Module-level singletons imported inside components    | `createStore` + React 19 `<XxxContext value={...}>` + `useXxxStore(selector)` |
| Prop-drilling feature store state/actions from `app/` | Read/write directly via `useXxxStore` / `useXxxActions`                       |
| Calling `pool.attach` during React render             | `useStore(pool.index, ...)` + `pool.retainVisibility` in `effect`             |
| Feature modules importing from `app/` or peers        | Strict feature isolation; compose across features in `app/`                   |
| Sockets, timers, or `AbortController` in state        | Closure variables or controllers outside reactive store state                 |
| `persist` without `partialize` or `merge` validation  | Minimal `partialize` + `version` + runtime validation in `merge`              |
| Cross-store imports inside domain store modules       | Inject narrow ports and wire cross-domain reactions in `runtime.ts`           |

## 7. References

- Zustand v5 Official Docs: `https://zustand.docs.pmnd.rs` (Flux-inspired practice, Slices pattern, Practice with no store actions, Initialize state with props, Prevent rerenders with `useShallow`, Persisting store data, How to reset state, Maps and Sets usage, TypeScript guides)
- TkDodo: _Working with Zustand_ (`https://tkdodo.eu/blog/working-with-zustand`) and _Zustand and React Context_ (`https://tkdodo.eu/blog/zustand-and-react-context`)
