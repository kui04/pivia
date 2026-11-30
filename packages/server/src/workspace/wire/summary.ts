import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import type { SessionSummary } from "@pivia/protocol";

import { SessionIdSchema } from "@pivia/protocol";
import { Value } from "typebox/value";

/**
 * Runtime facts of one session that no session file can describe.
 *
 * A row is projected from disk, so the two fields that describe the live runtime are missing there;
 * the registry reports them, and the catalog merges them into the row it shows.
 */
export type SessionRuntimeFacts = Pick<SessionSummary, "attachedClients" | "runtimeState">;

/**
 * Project one SDK `SessionInfo` row onto the catalog summary.
 *
 * Returns `null` when the header id cannot travel on the wire. The protocol id pattern mirrors
 * `assertValidSessionId`, and an old or hand-edited session file can still hold something else;
 * skipping that row costs one list entry, while letting it through would fail the whole snapshot
 * at serialization time.
 *
 * The SDK reports a session's creation time from its header. A file whose timestamp did not parse
 * falls back to its last modification, then to the epoch, so a row never carries `NaN`, which JSON
 * would turn into `null` and the client schema would reject.
 *
 * `runtimeState` and `attachedClients` are runtime facts that no file can describe; a session with
 * no live runtime is idle and unattached. The catalog replaces both from the registry.
 */
export function toSessionSummary(info: SessionInfo): null | SessionSummary {
    if (!Value.Check(SessionIdSchema, info.id)) {
        return null;
    }
    return {
        attachedClients: 0,
        createdAtMs: epochMsOrNull(info.created) ?? epochMsOrNull(info.modified) ?? 0,
        cwd: info.cwd,
        firstMessage: info.firstMessage,
        id: info.id,
        name: info.name ?? null,
        runtimeState: "idle",
    };
}

/** Epoch milliseconds of one SDK date, or `null` when the stored timestamp did not parse. */
function epochMsOrNull(date: Date): null | number {
    const value = date.getTime();
    return Number.isFinite(value) ? value : null;
}
