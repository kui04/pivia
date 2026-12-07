import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HOST_ID_FILENAME, resolveHostId } from "./host-id.ts";
import { createLogger } from "./logger.ts";

describe("resolveHostId", () => {
    const tempDirs: string[] = [];

    const makeTempDir = (): string => {
        const dir = mkdtempSync(join(tmpdir(), "pivia-host-id-"));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        for (const dir of tempDirs.splice(0)) {
            rmSync(dir, { force: true, recursive: true });
        }
    });

    it("creates a persistent host id file in a missing directory and reuses it on subsequent calls", () => {
        const root = makeTempDir();
        const nested = join(root, "nested", "sessions");

        const first = resolveHostId(nested);
        const second = resolveHostId(nested);

        expect(first.length).toBeGreaterThan(0);
        expect(second).toBe(first);
        expect(readFileSync(join(nested, HOST_ID_FILENAME), "utf8").trim()).toBe(first);
    });

    it("trims whitespace and newlines from an existing host id file", () => {
        const dir = makeTempDir();
        writeFileSync(join(dir, HOST_ID_FILENAME), "  host-abc-123 \n\n", "utf8");

        expect(resolveHostId(dir)).toBe("host-abc-123");
    });

    it("regenerates and overwrites an empty or whitespace-only host id file", () => {
        const dir = makeTempDir();
        const filePath = join(dir, HOST_ID_FILENAME);
        writeFileSync(filePath, "   \n\t ", "utf8");

        const resolved = resolveHostId(dir);

        expect(resolved.length).toBeGreaterThan(0);
        expect(readFileSync(filePath, "utf8").trim()).toBe(resolved);
    });

    it("falls back to an ephemeral id and warns when the target path is not writable", () => {
        const root = makeTempDir();
        const blockerFile = join(root, "not-a-directory");
        writeFileSync(blockerFile, "x", "utf8");
        const logger = createLogger({ level: "silent" });
        const warnSpy = vi.spyOn(logger, "warn");

        const resolved = resolveHostId(blockerFile, logger);

        expect(resolved.length).toBeGreaterThan(0);
        expect(warnSpy).toHaveBeenCalledTimes(1);
    });
});
