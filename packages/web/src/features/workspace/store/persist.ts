import { type HostId, HostIdSchema, type SessionId, SessionIdSchema } from "@pivia/protocol";
import { Type } from "typebox";
import { Value } from "typebox/value";

import type { PersistedWorkspace, PinsByHost } from "./types";

const PersistedWorkspaceRecordSchema = Type.Object(
    {
        pinsByHost: Type.Optional(Type.Unknown()),
    },
    { additionalProperties: true },
);

const UnknownRecordSchema = Type.Record(Type.String(), Type.Unknown());
const UnknownArraySchema = Type.Array(Type.Unknown());

/**
 * Parse untrusted persisted workspace data from `localStorage`.
 *
 * Drops malformed host keys and invalid `SessionId` entries instead of throwing during hydration.
 */
export function parsePersistedWorkspace(persisted: unknown): PersistedWorkspace {
    if (!Value.Check(PersistedWorkspaceRecordSchema, persisted)) {
        return { pinsByHost: {} };
    }
    return {
        pinsByHost: parsePinsByHost(persisted.pinsByHost),
    };
}

function parsePinsByHost(raw: unknown): PinsByHost {
    if (!Value.Check(UnknownRecordSchema, raw)) {
        return {};
    }

    const result: Record<HostId, readonly SessionId[]> = {};
    for (const [hostId, entries] of Object.entries(raw)) {
        if (!Value.Check(HostIdSchema, hostId) || !Value.Check(UnknownArraySchema, entries)) {
            continue;
        }
        const seen = new Set<SessionId>();
        const valid: SessionId[] = [];
        for (const item of entries) {
            if (Value.Check(SessionIdSchema, item) && !seen.has(item)) {
                seen.add(item);
                valid.push(item);
            }
        }
        if (valid.length > 0) {
            result[hostId] = valid;
        }
    }
    return result;
}
