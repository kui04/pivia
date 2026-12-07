import type { HostId } from "@pivia/protocol";

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Logger } from "./logger.ts";

/** Filename inside the server data directory holding the persistent unique host identifier. */
export const HOST_ID_FILENAME = ".pivia-host-id";

type ReadHostIdResult =
    { readonly hostId: HostId; readonly kind: "present" } | { readonly kind: "empty" } | { readonly kind: "missing" };

/**
 * Resolve or create a persistent unique host identifier under `dir`.
 *
 * Clients namespace local caches by `hostId` instead of URL so distinct servers on the same
 * loopback port stay isolated while the same server reached via different addresses shares one cache.
 * Filesystem errors fall back to an ephemeral UUID so startup is never blocked.
 */
export function resolveHostId(dir: string, logger?: Logger): HostId {
    const filePath = join(dir, HOST_ID_FILENAME);
    const generated = randomUUID();

    try {
        const existing = readExistingHostId(filePath);
        if (existing.kind === "present") {
            return existing.hostId;
        }

        mkdirSync(dir, { recursive: true });
        if (existing.kind === "empty") {
            writeFileSync(filePath, `${generated}\n`, "utf8");
            return generated;
        }

        try {
            writeFileSync(filePath, `${generated}\n`, { encoding: "utf8", flag: "wx" });
            return generated;
        } catch (error) {
            if (isErrorWithCode(error, "EEXIST")) {
                const raced = readExistingHostId(filePath);
                if (raced.kind === "present") {
                    return raced.hostId;
                }
                writeFileSync(filePath, `${generated}\n`, "utf8");
                return generated;
            }
            throw error;
        }
    } catch (error) {
        logger?.warn({ dir, err: error }, "failed to persist host id; using an ephemeral id");
        return generated;
    }
}

function isErrorWithCode(error: unknown, code: string): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function readExistingHostId(filePath: string): ReadHostIdResult {
    try {
        const trimmed = readFileSync(filePath, "utf8").trim();
        return trimmed.length > 0 ? { hostId: trimmed, kind: "present" } : { kind: "empty" };
    } catch (error) {
        if (isErrorWithCode(error, "ENOENT")) {
            return { kind: "missing" };
        }
        throw error;
    }
}
