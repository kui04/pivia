# Sessions

This server hosts many sessions at once; every Pi mode hosts one. The rules below follow from that difference.

## One runtime per session file

Pi does not lock session files, so a second runtime on one file would overwrite the first one's leaf. A file is therefore opened at most once, and many sockets share that one runtime.

## Two ways to change the session

An extension may replace the conversation inside a runtime; every attached socket follows that replacement.

The web UI never replaces: "new session", "fork from this message", "clone", and opening another session create or open another runtime and leave the current one alone. A click is not running inside a runtime, so it must not move a second tab that watches the same session.

An extension may also ask to shut down. That releases its own runtime only: the server keeps every other session and the process alive. Pi exits the process instead, because it hosts one session.

## A session id always has an owner

> A session id resolves if and only if an open runtime holds it or a file on disk holds it.

New sessions are created by `session:create` on the client socket that uses them, so there is no pending table and no grace timer; a session that never receives a message leaves no file and disappears when that client detaches or disconnects. A branch stays an HTTP request and answers only after the registry has made its new file locatable, so the client can attach at once with `session:attach`.

## Differences from the Pi terminal

Session behavior follows Pi's RPC mode, not its terminal mode. Three gaps are deliberate and have no code to point at:

- Project trust is not resolved; every project is treated as trusted.
- `httpProxy` and `httpIdleTimeoutMs` are not applied, because the SDK does not export those functions.
- `scopedModels` is not passed, so model cycling uses the session default.
