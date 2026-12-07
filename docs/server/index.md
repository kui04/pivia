# Server

`packages/server` serves the wire contract from `packages/protocol` and hosts the Pi runtime.

A domain owns its files in one directory: `auth/`, `cli/`, `fs/`, `session/`, `workspace/`. Machinery shared across domains stays at the root (`app.ts` composes the application, `logger.ts` owns the logging boundary, `session-root.ts` resolves Pi's session directory) or in `http/` (`ServerApp` type and request errors) and `ws/` (transport-only `/ws` routing, framing, heartbeat, and backpressure). Domains mount their HTTP routes in `<domain>/routes.ts` and their WebSocket channels in `<domain>/ws.ts` (`session/ws.ts`, `workspace/ws.ts`) in `app.ts` without importing transport internals into `ws/`. Unit tests sit beside their source, and test-only helpers live in `testing/`, which the build excludes.

A domain builds the objects of its wire contract in `<domain>/wire/`. A wire builder is a pure function: it reads SDK values and returns a protocol object. It does no I/O, keeps no state, keeps no dependency on domain runtime modules, and never mutates its input. Everything with lifecycle or transport stays outside `wire/` (`session/runtime/` isolates the single-session host and its append/UI helpers).

The `/ws` client socket route writes through `createSender`. `ws/queue.ts` owns the frame and the backpressure gate: it writes only while the sender reports `writable: true`, and otherwise holds the domain's `PendingMessages` (`session/outbound/`, `workspace/pending.ts`). A stream whose conflation is lossless has no recovery (`workspace/pending.ts`); a lossy one replaces a dropped backlog with one message instead of replaying it (`session/outbound/`).

Pi types come from the SDK, wire types come from `@pivia/protocol`, and this package declares only what exists on the server alone.

A name ending in `Options` is configuration handed to a constructor, factory, registrar, or stateful operation and kept or acted on by the target; `Input` is data one pure function or projection consumes; `Flags` is a raw command-line value that is not validated yet.

Session hosting rules live in [sessions.md](sessions.md).
