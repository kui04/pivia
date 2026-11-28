import type { SyncCursor, SyncSeq } from "./clock.ts";

/** Standard delta archetype for keyed entity collections. */
export type CollectionDelta<TId extends string, TItem, TPatch> =
    | { readonly id: TId; readonly op: "patch"; readonly patch: TPatch }
    | { readonly id: TId; readonly op: "remove" }
    | { readonly item: TItem; readonly op: "upsert" };

/** Generic payload container switching transparently between inline WS frames and HTTP fetches. */
export type Delivery<T, THttpMeta> =
    { readonly data: T; readonly mode: "inline" } | { readonly meta: THttpMeta; readonly mode: "http" };

/**
 * Extended reducer contract for domains whose snapshots or deltas may offload payloads to HTTP.
 *
 * Returning a non-null descriptor switches the client into `hydrating_http` before subsequent
 * deltas are applied.
 */
export interface HydratableSyncReducer<TState, TSnapshot, TDelta, THydration = never> extends SyncReducer<
    TState,
    TSnapshot,
    TDelta
> {
    inspectDelta?(delta: TDelta, state: TState): null | THydration;
    inspectSnapshot?(snapshot: TSnapshot, state: TState): null | THydration;
    /** Optional non-fatal recovery when an HTTP hydration fails (keeps live WS deltas flowing). */
    recoverHydrationFailure?(prevState: TState, descriptor: THydration, message: string): TState;
}

/** One delta paired with its monotonic domain sequence number (`seq >= 1`). */
export interface SequencedDelta<D extends string, TDelta> {
    readonly payload: TDelta;
    readonly seq: SyncSeq<D>;
}

/** Standard server-to-client synchronization envelope shared by every SyncStream domain. */
export type SyncFrame<D extends string, TSnapshot, TDelta> =
    | {
          readonly cursor: SyncCursor<D>;
          readonly delta: TDelta;
          readonly type: "sync:delta";
      }
    | {
          readonly cursor: SyncCursor<D>;
          readonly deltas: readonly SequencedDelta<D, TDelta>[];
          readonly fromSeq: SyncSeq<D>;
          readonly type: "sync:replay";
      }
    | {
          readonly cursor: SyncCursor<D>;
          readonly snapshot: TSnapshot;
          readonly type: "sync:snapshot";
      }
    | {
          readonly reason: SyncServerResyncReason;
          readonly type: "sync:resync";
      };

/** Client handshake parameters carrying an optional cursor and optional domain-specific hint. */
export interface SyncHandshake<D extends string, THint = undefined> {
    readonly cursor?: SyncCursor<D> | undefined;
    readonly hint?: THint | undefined;
}

/** Pure state reduction contract consumed by `SyncStreamClient`. */
export interface SyncReducer<TState, TSnapshot, TDelta> {
    applyDelta(prev: TState, delta: TDelta): TState;
    applySnapshot(prev: TState, snapshot: TSnapshot): TState;
}

/** All reasons that trigger client resynchronization, including client-detected integrity faults. */
export type SyncResyncReason = "hydration_gap" | "invalid_replay" | "pending_overflow" | SyncServerResyncReason;

/** Resynchronization reasons sent by the server on `sync:resync`. */
export type SyncServerResyncReason = "buffer_evicted" | "epoch_changed" | "gap";
