# Zustand State Management

State management rules for `packages/web`, verified against `zustand` 5.1.0, React 19, and repository TypeScript settings (`strict`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`).

## 1. Where State Belongs

| State kind                    | Owner                                               | Examples                                                             |
| ----------------------------- | --------------------------------------------------- | -------------------------------------------------------------------- |
| Local, ephemeral UI state     | React `useState` / `useReducer`                     | Dialog open flag, hover state, draft input                           |
| Navigable route state         | React Router URL params                             | Active `:sessionId`, route path                                      |
| Shared client or domain state | Zustand store (`packages/web/src/stores/<domain>/`) | Auth phase, workspace catalog/filters, per-session sync state        |
| Mutable runtime handles       | Closure variables or refs outside store state       | WebSockets, timers, `AbortController`, generation counters, LRU maps |

- Do not store class instances, sockets, timers, or cheaply derived data in reactive Zustand fields.

## 2. Store Architecture

- **Domain factories & composition root**: each domain under `packages/web/src/stores/<domain>/` exports a factory (`createXxxStore(options)`) with injected dependencies, zero cross-store imports, and zero module-load side effects. Wire cross-store reactions and app singletons only in `packages/web/src/stores/index.ts` (`createAppStores`).
- **Node-testable**: keep store modules free of React component and CSS imports so unit tests run directly in Node (`vitest --project=unit`).
- **`create` vs `createStore` + Context**:
    - Use `create` (`zustand`) for app-wide singletons wired at the composition root.
    - Use `createStore` (`zustand/vanilla`) + React Context + `useStore` (`zustand`) when a store initializes from props, exists as multiple independent instances (such as split panes), or needs clean overrides in tests/stories without prop-drilling raw store objects. Hold the instance in `useState(() => createXxxStore(...))` inside the provider so re-renders never recreate it.
- **Slices**: when one domain store grows beyond a single cohesive concern, split it with `StateCreator<FullStore, Mutators, [], Slice>` instead of creating cross-importing sibling stores.

## 3. TypeScript and Store Shape (v5)

- Always use curried syntax: `create<MyStore>()(...)` or `createStore<MyStore>()(...)`.
- Separate `XxxState` (`readonly` fields) and `XxxActions`, and group actions under a single `actions` object. `state.actions` keeps a stable reference forever, so one `useXxxActions()` hook replaces repetitive action selectors with zero extra re-renders:

```ts
export interface FilterStore extends FilterState {
    readonly actions: FilterActions;
}

export const createFilterStore = () =>
    create<FilterStore>()((set) => ({
        ...initialFilterState,
        actions: {
            setQuery: (query) => set({ query }),
            reset: () => set(initialFilterState),
        },
    }));
```

- Name actions after domain events (`commitSyncedCatalog`, `markUnauthorized`), not generic setters (`setData`). Keep complex transitions in pure reducers (`reducer.ts`, `model.ts`).
- Return the previous `state` reference unchanged from `set((state) => ...)` on a no-op so subscribers do not fire.
- Reset data fields with `set(initialXxxState)` (preserving `actions`), or replace the full store in tests with `store.setState(store.getInitialState(), true)`. In v5, `replace: true` requires a complete `T`.

## 4. Selectors and Render Performance

Zustand v5 uses `useSyncExternalStore` and compares selector outputs with `Object.is`.

- **Never subscribe to the whole store** (`useXxxStore()`).
- **Export custom selector hooks** from `@/stores/<domain>` (`useAuthPhase`, `useAuthActions`) instead of scattering raw `store((s) => s.field)` calls across components.
- **Atomic selectors & `useShallow`**:
    - Use atomic selectors for single primitives or stable references (no `useShallow` needed).
    - Wrap any selector returning a new object, array, `Set`, or `Map` with `useShallow` from `zustand/react/shallow`. Unwrapped object selectors cause an infinite re-render loop in Zustand v5 + React 19. (v5 removed the second equality-function argument on `create` hooks.)

```ts
import { useShallow } from "zustand/react/shallow";

const { query, selectedId } = useWorkspaceStore(
    useShallow((state) => ({ query: state.query, selectedId: state.selectedId })),
);
```

- **Keep selectors O(1)**: select raw immutable inputs from the store; run heavy projections in `useMemo` or dedicated builders.
- **Non-reactive reads**: use `store.getState()` inside event handlers, effects, and non-React code.

## 5. Side Effects, Middleware, and Testing

- **External subscriptions**: use `subscribeWithSelector` (`zustand/middleware`) when non-React coordinators (such as `SessionPool`) watch a specific slice instead of every update. Always unsubscribe in `dispose()`.
- **Async race guards**: deduplicate single-flight requests (for StrictMode double-mounts) and guard superseded async work with a generation counter or `AbortSignal`.
- **Middleware order** (outer to inner): `devtools` (dev only) -> `persist` -> `subscribeWithSelector` -> (`immer`, if ever added) -> state creator.
- **`persist` v5 rules**:
    - Always pass `partialize` so only durable user preferences (never transient sync state or `actions`) persist.
    - Validate persisted data in `merge` / `migrate` as untrusted input.
    - Guard `localStorage` with an in-memory fallback and skip unchanged writes in `StateStorage.setItem`.
    - In v5, `persist` no longer writes initial state on store creation; writes happen only after a state update.
- **Testing**: create fresh factory instances per test/story, or reset singletons in `beforeEach` via `store.setState(store.getInitialState(), true)`.

## 6. Anti-Patterns

| Avoid                                                | Use instead                                            |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `const store = useXxxStore()`                        | Atomic selector hook or `useShallow`                   |
| `useXxxStore((s) => ({ a: s.a, b: s.b }))`           | Wrap with `useShallow(...)` or split into atomic hooks |
| 10+ inline `store((s) => s.x)` calls in a component  | Domain selector hooks + one `useXxxActions()` hook     |
| Prop-drilling raw store objects for stories/tests    | `createStore` + React Context + `useStore`             |
| Sockets, timers, or caches inside state fields       | Closure variables or controllers outside store state   |
| `persist` without `partialize` or `merge` validation | Minimal `partialize` + runtime validation in `merge`   |
| Cross-store imports inside store modules             | Inject callbacks and wire in `stores/index.ts`         |

## 7. References

- Zustand v5 Official Docs: `https://zustand.docs.pmnd.rs`
- TkDodo: _Working with Zustand_ (`https://tkdodo.eu/blog/working-with-zustand`) and _Zustand and React Context_ (`https://tkdodo.eu/blog/zustand-and-react-context`)
