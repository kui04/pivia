import type { CatalogSnapshot, CatalogStreamMessage } from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { CatalogStreamMessageSchema } from "@pivia/protocol";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Value } from "typebox/value";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { FileWatcher } from "../fs/watcher.ts";

import { FileWatcher as Watcher } from "../fs/watcher.ts";
import { createLogger, type Logger } from "../logger.ts";
import { SessionCatalog } from "./catalog.ts";

interface Recording {
    readonly messages: CatalogStreamMessage[];
}

interface TestCatalog {
    readonly catalog: SessionCatalog;
    readonly recording: Recording;
    readonly warnings: unknown[];
}

const roots: string[] = [];
const catalogInstances: SessionCatalog[] = [];
const watcherInstances: FileWatcher[] = [];

function attach(catalog: SessionCatalog, recording: Recording): () => void {
    return catalog.attach((message) => {
        recording.messages.push(message);
    });
}

/** Pino logger that captures its JSON lines, so a test can assert what the catalog logged. */
function createCapturingLogger(): { lines: unknown[]; logger: Logger } {
    const lines: unknown[] = [];
    const logger = createLogger({
        destination: {
            write(line: string) {
                lines.push(JSON.parse(line) as unknown);
            },
        },
        level: "warn",
    });
    return { lines, logger };
}

/** Real session file written through the SDK, so its entries match Pi's own format. */
function createSession(dir: string, text: string): string {
    const manager = SessionManager.create(process.cwd(), dir);
    manager.appendMessage({ content: [{ text, type: "text" }], role: "user", timestamp: 0 });
    return manager.getSessionId();
}

function makeCatalog(dir: string, throttleMs?: number): TestCatalog {
    const recording: Recording = { messages: [] };
    const { lines, logger } = createCapturingLogger();
    let watch: { dir: string; watcher: FileWatcher } | undefined;
    if (throttleMs !== undefined) {
        const watcher = new Watcher({ logger, throttleMs });
        watcherInstances.push(watcher);
        watch = { dir, watcher };
    }
    const catalog = new SessionCatalog({ listDir: dir, logger, nowMs: () => 123, watch });
    catalogInstances.push(catalog);
    return { catalog, recording, warnings: lines };
}

function makeRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), "pivia-catalog-test-"));
    roots.push(dir);
    return dir;
}

function onlyRemove(message: CatalogStreamMessage | undefined): { id: string } {
    if (message === undefined || message.type !== "catalog:remove") {
        throw new Error("Expected a catalog remove.");
    }
    return { id: message.id };
}

function onlySnapshot(recording: Recording): CatalogSnapshot {
    const first = recording.messages[0];
    if (first === undefined || first.type !== "catalog:snapshot") {
        throw new Error("Expected the first message to be a catalog snapshot.");
    }
    return first.snapshot;
}

function onlyUpsert(message: CatalogStreamMessage | undefined): { id: string } {
    if (message === undefined || message.type !== "catalog:upsert") {
        throw new Error("Expected a catalog upsert.");
    }
    return { id: message.session.id };
}

function removeSession(dir: string, id: string): void {
    for (const name of readdirSync(dir)) {
        if (name.includes(id)) {
            rmSync(join(dir, name), { force: true });
        }
    }
}

/** Wait until `condition` holds so filesystem tests never depend on a fixed delay. */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
    const startedAt = Date.now();
    while (!condition()) {
        if (Date.now() - startedAt > timeoutMs) {
            throw new Error("Timed out waiting for a condition.");
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

afterEach(() => {
    for (const catalog of catalogInstances.splice(0)) {
        catalog.dispose();
    }
});

afterAll(async () => {
    for (const watcher of watcherInstances.splice(0)) {
        await watcher.dispose();
    }
    for (const dir of roots.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("SessionCatalog", () => {
    it("sends one snapshot per attachment and only changes after it", async () => {
        const dir = makeRoot();
        const firstId = createSession(dir, "first");
        const { catalog, recording: first } = makeCatalog(dir);

        attach(catalog, first);
        await waitFor(() => first.messages.length === 1);

        const snapshot = onlySnapshot(first);
        const [row] = snapshot.sessions;

        expect(snapshot.updatedAtMs).toBe(123);
        expect(row).toMatchObject({
            attachedClients: 0,
            cwd: process.cwd(),
            firstMessage: "first",
            id: firstId,
            name: null,
            runtimeState: "idle",
        });
        expect(typeof row?.createdAtMs).toBe("number");

        const secondId = createSession(dir, "second");
        const second: Recording = { messages: [] };
        attach(catalog, second);
        await waitFor(() => second.messages.length === 1);

        expect(onlySnapshot(second).sessions).toHaveLength(2);
        await waitFor(() => first.messages.length === 2);
        expect(onlyUpsert(first.messages[1]).id).toBe(secondId);

        removeSession(dir, firstId);
        const third: Recording = { messages: [] };
        attach(catalog, third);
        await waitFor(() => third.messages.length === 1);

        expect(onlySnapshot(third).sessions.map((session) => session.id)).toEqual([secondId]);
        await waitFor(() => first.messages.length === 3);
        await waitFor(() => second.messages.length === 2);
        expect(onlyRemove(first.messages[2]).id).toBe(firstId);
        expect(onlyRemove(second.messages[1]).id).toBe(firstId);

        // A further attachment rescans without a change, so no client hears about it.
        const fourth: Recording = { messages: [] };
        attach(catalog, fourth);
        await waitFor(() => fourth.messages.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 50));

        expect(first.messages).toHaveLength(3);
        expect(second.messages).toHaveLength(2);

        // Every pushed message must satisfy the protocol schema, so the browser can trust its
        // decoder instead of second-guessing the server.
        for (const message of [...first.messages, ...second.messages, ...third.messages, ...fourth.messages]) {
            expect(Value.Check(CatalogStreamMessageSchema, message)).toBe(true);
        }
    });

    it("skips a session whose id cannot travel on the wire", async () => {
        const dir = makeRoot();
        writeFileSync(
            join(dir, "broken.jsonl"),
            `${JSON.stringify({
                cwd: "/tmp",
                id: "../escape",
                timestamp: "2026-01-01T00:00:00.000Z",
                type: "session",
                version: 3,
            })}\n`,
        );
        const { catalog, recording, warnings } = makeCatalog(dir);

        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);

        expect(onlySnapshot(recording).sessions).toEqual([]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatchObject({ id: "../escape" });
    });

    it("keeps a detached client out of later broadcasts", async () => {
        const dir = makeRoot();
        createSession(dir, "first");
        const { catalog, recording } = makeCatalog(dir);

        const detach = attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);
        detach();
        createSession(dir, "second");

        const other: Recording = { messages: [] };
        attach(catalog, other);
        await waitFor(() => other.messages.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 50));

        expect(recording.messages).toHaveLength(1);
        expect(onlySnapshot(other).sessions).toHaveLength(2);
    });

    it("locates the file of a session it scanned", async () => {
        const dir = makeRoot();
        const id = createSession(dir, "first");
        const { catalog, recording } = makeCatalog(dir);

        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);

        expect(catalog.locate(id)?.endsWith(".jsonl")).toBe(true);
        expect(catalog.locate(id)).toContain(id);
        expect(catalog.locate("missing")).toBeUndefined();
    });

    it("remembers a file no scan has seen and lets the next scan take over", async () => {
        const dir = makeRoot();
        const { catalog, recording } = makeCatalog(dir);
        const id = createSession(dir, "late");
        const remembered = join(dir, "remembered.jsonl");

        await catalog.remember(id, remembered);
        expect(catalog.locate(id)).toBe(remembered);

        // The scan that runs after the file exists replaces the remembered path with the real one.
        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);
        expect(catalog.locate(id)).toContain(id);
    });

    it("replaces the runtime facts of a row it already sent", async () => {
        const dir = makeRoot();
        const id = createSession(dir, "first");
        const { catalog, recording } = makeCatalog(dir);

        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);
        const [row] = onlySnapshot(recording).sessions;

        catalog.publishFacts(id, { attachedClients: 1, runtimeState: "streaming" });

        expect(recording.messages[1]).toEqual({
            session: { ...row, attachedClients: 1, runtimeState: "streaming" },
            type: "catalog:upsert",
        });

        // The same facts twice describe no change, so no client hears about it again.
        catalog.publishFacts(id, { attachedClients: 1, runtimeState: "streaming" });
        expect(recording.messages).toHaveLength(2);
    });

    it("keeps the facts of a session whose file does not exist yet", async () => {
        const dir = makeRoot();
        // A session writes its file only with the first message, so this one is invisible to a scan.
        const manager = SessionManager.create(process.cwd(), dir);
        const { catalog, recording } = makeCatalog(dir);

        catalog.publishFacts(manager.getSessionId(), { attachedClients: 1, runtimeState: "streaming" });
        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);
        expect(onlySnapshot(recording).sessions).toEqual([]);

        manager.appendMessage({ content: [{ text: "first", type: "text" }], role: "user", timestamp: 0 });
        const later: Recording = { messages: [] };
        attach(catalog, later);
        await waitFor(() => later.messages.length === 1);

        expect(onlySnapshot(later).sessions).toEqual([
            expect.objectContaining({ attachedClients: 1, firstMessage: "first", runtimeState: "streaming" }),
        ]);
    });

    it("rescans when the watcher reports a change", async () => {
        const dir = makeRoot();
        const { catalog, recording } = makeCatalog(dir, 50);

        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);
        // chokidar finishes its initial scan first; let it arm before the new file appears.
        await new Promise((resolve) => setTimeout(resolve, 300));

        const createdId = createSession(dir, "arrived later");

        await waitFor(() => recording.messages.length === 2);
        expect(onlyUpsert(recording.messages[1]).id).toBe(createdId);
    });

    it("sends nothing after dispose", async () => {
        const dir = makeRoot();
        const { catalog, recording } = makeCatalog(dir, 50);

        attach(catalog, recording);
        await waitFor(() => recording.messages.length === 1);
        catalog.dispose();
        createSession(dir, "after dispose");
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(recording.messages).toHaveLength(1);
    });
});
