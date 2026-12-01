import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { FileWatcher } from "./watcher.ts";

import { createLogger } from "../logger.ts";
import { FileWatcher as Watcher } from "./watcher.ts";

const silentLogger = createLogger({ level: "silent" });

const roots: string[] = [];
const watchers: FileWatcher[] = [];

/** chokidar finishes its initial scan before it reports new files; let it arm. */
async function armWatcher(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 300));
}

function makeRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), "pivia-watcher-test-"));
    roots.push(dir);
    return dir;
}

function makeWatcher(throttleMs = 50): FileWatcher {
    const watcher = new Watcher({ logger: silentLogger, throttleMs });
    watchers.push(watcher);
    return watcher;
}

/** Wait until `condition` holds so a test never depends on one fixed delay. */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
    const startedAt = Date.now();
    while (!condition()) {
        if (Date.now() - startedAt > timeoutMs) {
            throw new Error("Timed out waiting for a condition.");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

afterEach(async () => {
    for (const watcher of watchers.splice(0)) {
        await watcher.dispose();
    }
    for (const dir of roots.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("FileWatcher", () => {
    it("reports a changed path in a batch", async () => {
        const root = makeRoot();
        const watcher = makeWatcher();
        const batches: (readonly string[])[] = [];
        watcher.watch(root, (paths) => {
            batches.push(paths);
        });
        await armWatcher();

        const file = join(root, "session.jsonl");
        writeFileSync(file, "{}\n");

        await waitFor(() => batches.some((batch) => batch.includes(file)));
    });

    it("delivers the same batch to every listener of one path", async () => {
        const root = makeRoot();
        const watcher = makeWatcher();
        const first: (readonly string[])[] = [];
        const second: (readonly string[])[] = [];
        watcher.watch(root, (paths) => {
            first.push(paths);
        });
        watcher.watch(root, (paths) => {
            second.push(paths);
        });
        await armWatcher();

        const file = join(root, "session.jsonl");
        writeFileSync(file, "{}\n");

        await waitFor(() => first.some((batch) => batch.includes(file)));
        expect(second).toEqual(first);
    });

    it("stops reporting after the last subscriber leaves", async () => {
        const root = makeRoot();
        const watcher = makeWatcher();
        const batches: (readonly string[])[] = [];
        const detach = watcher.watch(root, (paths) => {
            batches.push(paths);
        });
        await armWatcher();
        detach();

        writeFileSync(join(root, "session.jsonl"), "{}\n");
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(batches).toEqual([]);
    });

    it("reports a path that does not exist yet", async () => {
        const root = makeRoot();
        const missing = join(root, "sessions");
        const watcher = makeWatcher();
        const batches: (readonly string[])[] = [];
        watcher.watch(missing, (paths) => {
            batches.push(paths);
        });
        await armWatcher();

        mkdirSync(missing);
        const file = join(missing, "session.jsonl");
        writeFileSync(file, "{}\n");

        await waitFor(() => batches.some((batch) => batch.includes(file)));
    });

    it("disposes without reporting and rejects further subscriptions", async () => {
        const root = makeRoot();
        const watcher = makeWatcher();
        const batches: (readonly string[])[] = [];
        watcher.watch(root, (paths) => {
            batches.push(paths);
        });
        await armWatcher();

        await watcher.dispose();
        await watcher.dispose();

        writeFileSync(join(root, "session.jsonl"), "{}\n");
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(batches).toEqual([]);
        expect(() => watcher.watch(root, () => {})).toThrow("FileWatcher is disposed.");
    });
});
