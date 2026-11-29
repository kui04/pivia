# Protocol

`packages/protocol` holds the wire contract shared by `packages/server` and `packages/web`.

A domain owns its wire types and its endpoints: `session/`, `workspace/`, `auth.ts`, `fs.ts`, `health.ts`. Machinery shared by every domain lives in `endpoint.ts` and `errors.ts`.
