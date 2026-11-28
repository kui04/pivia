# Versioned Incremental Synchronization

## 1. Design Principles

Real-time views in Pivia replicate server state over WebSockets and recover across disconnects, server restarts, and large payloads across `packages/protocol`, `packages/server`, and `packages/web`.

1. **Single monotonic clock per stream**: each domain stream owns one logical clock `(SyncEpoch<D>, SyncSeq<D>)`. Mutations increment `seq` by `1` (`0` is reserved for empty snapshots and `fromSeq` anchors; deltas start at `1`) and enter the replay buffer in causal order.
2. **Compile-time domain isolation**: branded `SyncEpoch<D>`, `SyncSeq<D>`, and `SyncCursor<D>` prevent mixing cursors across domains. `evaluateDeltaCursor` returns a four-variant `DeltaCursorDecision<D>` (`apply`, `duplicate`, `gap`, `epoch_mismatch`).
3. **Orthogonal Sync and RPC planes**: server-to-client replication (`sync:*`) and optional client-to-server commands (`rpc:*`) share one WebSocket without sharing sequence numbers or queue semantics.
4. **Transparent payload offloading**: large snapshot or delta fields use `Delivery<T, THttpMeta>` (`inline` vs `http`). Clients fetch offloaded slices over HTTP while buffering newer deltas in order.
5. **Bounded memory and slow-consumer protection**: replay buffers and pending queues are bounded, and slow WebSocket consumers close with `WS_CLOSE_CODE.slowConsumer`.

## 2. Architecture

```mermaid
flowchart TD
    subgraph Protocol["packages/protocol/src/sync"]
        P_Types["clock.ts + stream.ts + codec.ts<br/>Clocks, SyncFrame, Delivery, codecs"]
    end

    subgraph Server["packages/server/src/sync"]
        S_Engine["replay-buffer.ts + stream-host.ts + ws-guard.ts<br/>ReplayRingBuffer, SyncStreamHost, backpressure & offload guards"]
    end

    subgraph Web["packages/web/src/lib/sync"]
        W_Client["stream-client.ts + collection-reducer.ts + reconnect.ts<br/>SyncStreamClient, CollectionDelta reducer, reconnect controller"]
    end

    subgraph Domain["Domain Stream (e.g. workspace, sessions)"]
        Endpoint["endpoints/ws.ts + domain codec"]
        ServerDomain["Server Service + WS Route"]
        ClientDomain["Client Store / Hook"]
    end

    P_Types --> Endpoint
    Endpoint --> ServerDomain
    Endpoint --> ClientDomain
    ServerDomain --> S_Engine
    S_Engine -->|"SyncFrame"| W_Client
    ClientDomain --> W_Client
```

## 3. Protocol Lifecycle

### 3.1 Three Recovery Tiers

```mermaid
sequenceDiagram
    participant C as SyncStreamClient
    participant H as SyncStreamHost
    participant B as ReplayRingBuffer

    Note over C,H: 1. Handshake with optional cursor and domain hint
    C->>H: Connect (epoch, afterSeq, optional hint)
    H->>B: since(cursor)

    alt Tier 1 Hit (same epoch and afterSeq within retained window)
        B-->>H: replay(fromSeq, deltas, headCursor)
        H-->>C: sync:replay (zero snapshot scan)
        C->>C: Validate 4-point contiguity and enter live
    else Tier 2/3 Fallback (no cursor, new epoch, or evicted)
        H->>H: Register client in handshaking buffer state
        H->>H: Async or sync getSnapshot(hint)
        Note over H,B: Concurrent publish(delta) writes to B and buffers frame per handshaking client
        H-->>C: sync:snapshot (cursor, inline or Delivery.http)
        H->>C: Drain buffered sync:delta where seq > snapshot.cursor.seq
        H->>H: Transition client to live
    end

    Note over C,H: 2. Steady-state delta push
    H->>B: publish(delta) -> atomic push(seq)
    H-->>C: sync:delta (cursor, delta)
    C->>C: evaluateDeltaCursor == apply -> fold delta

    Note over C,H: 3. Gap detection and recovery
    H-->>C: sync:delta with seq > current.seq + 1
    C->>C: Enter resyncing (single-flight + backoff)
    C->>H: Reconnect with resumeCursor (or blank cursor on replay/overflow fault)
```

- **Tier 1 (`sync:replay`)**: cursor matches current epoch and retained window; skips snapshot construction.
- **Tier 2 (hint-assisted `sync:snapshot`)**: Tier 1 misses, but domain `THint` (such as a cached prefix anchor) lets `getSnapshot(hint)` return only the missing slice.
- **Tier 3 (full `sync:snapshot`)**: neither valid cursor nor usable hint exists.

### 3.2 Client State Machine (`SyncStreamClient`)

```mermaid
flowchart LR
    subgraph WS["WebSocket Synchronization Track (SyncPhase)"]
        W_Idle["idle"] -->|"markConnecting()"| W_Conn["connecting"]
        W_Conn -->|"sync:snapshot (inline)"| W_Live["live (cursor)"]
        W_Conn -->|"sync:snapshot (Delivery.http)"| W_Hydrate["hydrating_http (pending deltas)"]
        W_Conn -->|"sync:replay (valid)"| W_Live
        W_Conn -->|"sync:replay (inspectDelta)"| W_Hydrate
        W_Hydrate -->|"HTTP ok + contiguous drain"| W_Live
        W_Hydrate -->|"HTTP failed (recoverable)"| W_Live
        W_Hydrate -->|"HTTP failed (no recovery)"| W_Error["error"]
        W_Live -->|"sync:delta (apply / duplicate)"| W_Live
        W_Live -->|"sync:delta (inspectDelta)"| W_Hydrate
        W_Live -->|"sync:delta (gap / epoch_mismatch) or sync:resync"| W_Resync["resyncing"]
        W_Live -->|"markReconnecting()"| W_Reconn["reconnecting (keep committedCursor)"]
        W_Reconn -->|"markConnecting()"| W_Conn
        W_Reconn -->|"sync:replay / sync:snapshot"| W_Live
        W_Reconn -->|"sync:resync or invalid replay"| W_Resync
        W_Resync -->|"markConnecting()"| W_Conn
        W_Resync -->|"valid snapshot or replay"| W_Live
    end

    subgraph Refresh["External HTTP Refresh Track (Orthogonal)"]
        R_Idle["idle"] -->|"beginExternalRefresh()"| R_Flight["in_flight"]
        R_Flight -->|"completeExternalRefresh()"| R_Done["Fold buffered deltas if not superseded"]
        R_Flight -->|"failExternalRefresh()"| R_Fail["Keep current data and SyncPhase intact"]
    end
```

## 4. Adding a Synchronized Domain

1. **Protocol (`packages/protocol`)**: define branded `SyncCursor<D>`, snapshot/delta codecs via `createSyncFrameParser`, `Delivery` fields via `parseDelivery`, and register the route in `packages/protocol/src/endpoints/ws.ts` (`WS_ENDPOINTS`).
2. **Server (`packages/server`)**: wire `ReplayRingBuffer`, `SyncStreamHost`, and `createBackpressureSender` in the WS route.
3. **Client (`packages/web`)**: build a `SyncReducer` (or `createCollectionSyncReducer` / `HydratableSyncReducer`), pair `SyncStreamClient` with `createReconnectController`, and pass `syncClient.handshakeCursor()` into `WS_ENDPOINTS.<domain>.buildPath(...)`.

### Reference Implementations

- **Collection without HTTP offload (`"catalog"`)**: `packages/protocol/src/workspace/ws.ts`, `packages/server/src/ws/workspace-socket.ts`, `packages/web/src/stores/workspace/model.ts`, `packages/web/src/pages/Workspace/useWorkspaceSync.ts`.
- **Stream with Tier 2 hint, `Delivery.http`, and RPC lane (`"session"`)**: `packages/protocol/src/sessions/ws.ts`, `packages/server/src/ws/session-socket.ts`, `packages/web/src/stores/session/reducer.ts`, `packages/web/src/stores/session/store.ts`.

### Non-Negotiable Invariants

1. **Unconditional `publish`**: call `host.publish(delta)` on every mutation even when `subscriberCount === 0` so `ReplayRingBuffer` stays gap-free.
2. **Subscribe-before-Snapshot & linearized `getSnapshot`**: `SyncStreamHost.attach` registers the handshaking client before reading a snapshot; async `getSnapshot` implementations must never pair stale state with a newer `SyncCursor<D>`.
3. **4-point `sync:replay` check**: `isValidSyncReplay` requires non-null `lastCursor`, matching `epoch`, `fromSeq === lastCursor.seq`, and contiguous `deltas`; any mismatch forces a blank-cursor resync.
4. **Orthogonal manual refresh**: run manual HTTP refreshes through `beginExternalRefresh` / `completeExternalRefresh` / `failExternalRefresh` so failed or stale HTTP responses never corrupt a `live` cursor.
5. **No fabricated cursors from cache**: hydrate local caches via `hydrateLocalState()` for display and hints only; keep the sync cursor `null` until an authoritative `sync:snapshot` or `sync:replay` arrives.
6. **Strict boundary validation**: decode inbound frames once with `createSyncFrameParser` and terminate union switches with `assertNever`.
