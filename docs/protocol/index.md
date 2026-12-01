# Protocol

`packages/protocol` holds the wire contract shared by `packages/server` and `packages/web`.

- `http/` owns shared HTTP machinery (`http/endpoint.ts` for route descriptors and `http/errors.ts` for `HttpErrorResponse`).
- `ws/` owns shared WebSocket machinery (`ws/base.ts` for descriptors, close codes, heartbeats, request IDs, and `WsErrorMessage`) and the multiplexed `/ws` endpoint (`ws/endpoint.ts`) that combines all domain messages.
- Domains own their wire types, HTTP endpoints, and domain WebSocket messages (`auth.ts`, `fs.ts`, `health.ts`, `session/`, `workspace/`). Multi-file domains keep each HTTP endpoint definition in its feature module (such as `session/branch.ts` and `session/transcript.ts`) and collect `*HttpEndpoints` in their `index.ts`.
