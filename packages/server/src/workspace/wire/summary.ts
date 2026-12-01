import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import type { SessionSummary } from "@pivia/protocol";

import { SessionIdSchema } from "@pivia/protocol";
import { Value } from "typebox/value";

/**
 * Runtime facts of one session that no session file can describe.
 *
 * The registry reports them and the catalog merges them into the row it projects from disk.
 */
export type SessionRuntimeFacts = Pick<SessionSummary, "attachedClients" | "runtimeState">;

/**
 * Project one SDK `SessionInfo` row onto the catalog summary.
 *
 * Returns `null` when the header id cannot travel: the protocol pattern mirrors
 * `assertValidSessionId`, and one bad row must not fail the whole snapshot at serialization time.
 * A timestamp that did not parse falls back to the last modification, then to the epoch, so a row
 * never carries `NaN`, which JSON turns into `null`.
 *
 * `runtimeState` and `attachedClients` are placeholders that the catalog replaces from the registry.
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
