import type { SessionMessageEntry } from "@earendil-works/pi-coding-agent";

import { parseSessionId, type SessionId } from "@pivia/protocol";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
    resolveSessionRoot,
    SessionCatalog,
    type SessionCatalogLogger,
    type SessionCatalogOptions,
} from "./catalog.ts";

interface LogRecord {
    readonly message: string;
    readonly record: Record<string, unknown>;
}

interface MessageFixture {
    readonly role: string;
    readonly text: string;
    readonly timestamp?: string;
}

interface SessionFixture {
    readonly cwd?: string;
    readonly id: string;
    readonly messages?: readonly MessageFixture[];
    readonly name?: string;
    readonly parentSession?: string;
    readonly timestamp?: string;
    /** `null` produces a v1 file without tree fields; defaults to v3. */
    readonly version?: null | number;
}

function sid(raw: string): SessionId {
    const parsed = parseSessionId(raw);
    if (parsed === null) {
        throw new Error(`Invalid test session id: ${raw}`);
    }
    return parsed;
}

const tempDirs: string[] = [];

afterEach(() => {
    let dir = tempDirs.pop();
    while (dir !== undefined) {
        rmSync(dir, { force: true, recursive: true });
        dir = tempDirs.pop();
    }
});

function buildSessionContent(fixture: SessionFixture): string {
    const timestamp = fixture.timestamp ?? "2026-03-01T10:00:00.000Z";
    const versioned = fixture.version !== null;
    const header: Record<string, unknown> = {
        cwd: fixture.cwd ?? "/tmp/pivia-project",
        id: fixture.id,
        timestamp,
        type: "session",
    };
    if (versioned) {
        header.version = fixture.version ?? 3;
    }
    if (fixture.parentSession !== undefined) {
        header.parentSession = fixture.parentSession;
    }

    const lines = [JSON.stringify(header)];
    let parentId: null | string = null;
    let index = 0;
    for (const message of fixture.messages ?? []) {
        const entryId = `entry-${index}`;
        const entryTimestamp = message.timestamp ?? timestamp;
        lines.push(
            JSON.stringify({
                type: "message",
                ...(versioned ? { id: entryId, parentId } : {}),
                message: {
                    content: message.text,
                    role: message.role,
                    timestamp: Date.parse(entryTimestamp),
                },
                timestamp: entryTimestamp,
            }),
        );
        parentId = entryId;
        index += 1;
    }
    if (fixture.name !== undefined) {
        lines.push(
            JSON.stringify({
                type: "session_info",
                ...(versioned ? { id: `entry-${index}`, parentId } : {}),
                name: fixture.name,
                timestamp,
            }),
        );
    }
    return lines.join("\n");
}

function createCatalog(options: SessionCatalogOptions): SessionCatalog {
    return new SessionCatalog({
        // Defaults keep the test away from the user's real home directory and session store.
        cwd: createTempDir("pivia-cwd-"),
        env: {},
        ...options,
    });
}

function createRecordingLogger(): { readonly logger: SessionCatalogLogger; readonly logs: LogRecord[] } {
    const logs: LogRecord[] = [];
    return {
        logger: {
            warn(record, message) {
                logs.push({ message, record });
            },
        },
        logs,
    };
}

function createTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function writeSessionFile(filePath: string, fixture: SessionFixture): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${buildSessionContent(fixture)}\n`, "utf8");
}

describe("resolveSessionRoot", () => {
    it("uses the default per-project root when nothing is configured", () => {
        const agentDir = createTempDir("pivia-agent-");
        expect(resolveSessionRoot({ agentDir, cwd: createTempDir("pivia-cwd-"), env: {} })).toEqual({
            dir: join(agentDir, "sessions"),
            isCustom: false,
        });
    });

    it("prefers --session-dir over the environment and the pi sessionDir setting", () => {
        const explicitDir = createTempDir("pivia-explicit-");
        const envDir = createTempDir("pivia-env-");
        const settingsDir = createTempDir("pivia-settings-");
        const agentDir = createTempDir("pivia-agent-");
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: settingsDir }), "utf8");
        const cwd = createTempDir("pivia-cwd-");

        expect(
            resolveSessionRoot({
                agentDir,
                cwd,
                env: { PI_CODING_AGENT_SESSION_DIR: envDir },
                sessionDir: explicitDir,
            }),
        ).toEqual({ dir: resolve(explicitDir), isCustom: true });
        expect(resolveSessionRoot({ agentDir, cwd, env: { PI_CODING_AGENT_SESSION_DIR: envDir } })).toEqual({
            dir: resolve(envDir),
            isCustom: true,
        });
        expect(resolveSessionRoot({ agentDir, cwd, env: {} })).toEqual({
            dir: resolve(settingsDir),
            isCustom: true,
        });
    });

    it("expands a leading ~ in PI_CODING_AGENT_SESSION_DIR", () => {
        const homeDir = createTempDir("pivia-home-");
        const previousHome = process.env.HOME;
        process.env.HOME = homeDir;
        try {
            expect(
                resolveSessionRoot({
                    agentDir: createTempDir("pivia-agent-"),
                    cwd: createTempDir("pivia-cwd-"),
                    env: { PI_CODING_AGENT_SESSION_DIR: "~/pivia-sessions" },
                }),
            ).toEqual({ dir: join(homeDir, "pivia-sessions"), isCustom: true });
        } finally {
            if (previousHome === undefined) {
                delete process.env.HOME;
            } else {
                process.env.HOME = previousHome;
            }
        }
    });

    it("treats blank option and environment values as unset", () => {
        const agentDir = createTempDir("pivia-agent-");
        expect(
            resolveSessionRoot({
                agentDir,
                cwd: createTempDir("pivia-cwd-"),
                env: { PI_CODING_AGENT_SESSION_DIR: "" },
                sessionDir: "   ",
            }),
        ).toEqual({ dir: join(agentDir, "sessions"), isCustom: false });
    });
});

describe("SessionCatalog", () => {
    it("lists sessions from the default per-project layout only", async () => {
        const agentDir = createTempDir("pivia-agent-");
        const sessionsRoot = join(agentDir, "sessions");
        writeSessionFile(join(sessionsRoot, "-tmp-project-a", "older.jsonl"), {
            cwd: "/tmp/project-a",
            id: "session-older",
            messages: [{ role: "user", text: "older question", timestamp: "2026-01-01T00:00:01.000Z" }],
            timestamp: "2026-01-01T00:00:00.000Z",
        });
        writeSessionFile(join(sessionsRoot, "-tmp-project-b", "newer.jsonl"), {
            cwd: "/tmp/project-b",
            id: "session-newer",
            messages: [
                { role: "user", text: "newer question", timestamp: "2026-02-01T00:00:01.000Z" },
                { role: "assistant", text: "newer answer", timestamp: "2026-02-01T00:00:02.000Z" },
            ],
            name: "Newer session",
            timestamp: "2026-02-01T00:00:00.000Z",
        });
        // A session file directly in the sessions root belongs to the flat custom layout.
        writeSessionFile(join(sessionsRoot, "direct.jsonl"), { id: "session-direct" });
        writeFileSync(join(sessionsRoot, "-tmp-project-a", "notes.txt"), "not a session\n", "utf8");

        const { logger } = createRecordingLogger();
        const catalog = createCatalog({ agentDir, logger, nowMs: () => 4242 });

        const result = await catalog.list();

        expect(result.updatedAtMs).toBe(4242);
        expect(result.sessions.map((session) => session.id)).toEqual(["session-newer", "session-older"]);
        expect(result.sessions[0]).toEqual({
            attachedClients: 0,
            createdAtMs: Date.parse("2026-02-01T00:00:00.000Z"),
            cwd: "/tmp/project-b",
            firstMessage: "newer question",
            hasParent: false,
            id: "session-newer",
            messageCount: 2,
            modifiedAtMs: Date.parse("2026-02-01T00:00:02.000Z"),
            name: "Newer session",
            runtimeState: "idle",
        });
        expect(result.sessions[1]?.name).toBeNull();
        expect(result.sessions[1]?.hasParent).toBe(false);

        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain("allMessagesText");
        expect(serialized).not.toContain(sessionsRoot);
    });

    it("preserves a long first user message in full in the session summary", async () => {
        const agentDir = createTempDir("pivia-agent-");
        const sessionDir = createTempDir("pivia-sessions-");
        const longMessage = "x".repeat(2_000);
        writeSessionFile(join(sessionDir, "long.jsonl"), {
            id: "session-long",
            messages: [{ role: "user", text: longMessage, timestamp: "2026-01-01T00:00:01.000Z" }],
        });

        const catalog = createCatalog({ agentDir, logger: createRecordingLogger().logger, sessionDir });
        const result = await catalog.list();

        expect(result.sessions).toHaveLength(1);
        expect(result.sessions[0]?.firstMessage).toBe(longMessage);
    });

    it("lists sessions from a flat custom directory and ignores nested files", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "flat.jsonl"), { id: "session-flat", messages: [] });
        writeSessionFile(join(sessionDir, "nested", "deep.jsonl"), { id: "session-nested", messages: [] });

        const { logger } = createRecordingLogger();
        const result = await createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir }).list();

        expect(result.sessions.map((session) => session.id)).toEqual(["session-flat"]);
    });

    it("skips malformed lines and files without a session header", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        const validContent = buildSessionContent({
            id: "session-kept",
            messages: [{ role: "user", text: "kept question" }],
        });
        writeFileSync(join(sessionDir, "prefixed.jsonl"), `{not json\n${validContent}\n{"foo":1}\n`, "utf8");
        writeFileSync(
            join(sessionDir, "no-header.jsonl"),
            `${JSON.stringify({ id: "only", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", type: "message" })}\n`,
            "utf8",
        );

        const { logger, logs } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        const result = await catalog.list();
        expect(result.sessions.map((session) => session.id)).toEqual(["session-kept"]);

        const detail = await catalog.getById(sid("session-kept"));
        expect(detail?.entries).toHaveLength(2);
        expect(logs.some((log) => log.message === "skipped malformed session lines")).toBe(true);
        const malformedLog = logs.find((log) => log.message === "skipped malformed session lines");
        expect(malformedLog?.record.skippedLines).toBe(2);
    });

    it("falls back to finite timestamps when the session header timestamp is malformed", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "bad-time.jsonl"), {
            id: "session-bad-time",
            messages: [],
            timestamp: "not-a-timestamp",
        });

        const { logger } = createRecordingLogger();
        const result = await createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir }).list();

        expect(result.sessions).toHaveLength(1);
        const session = result.sessions[0];
        expect(session?.createdAtMs).toBe(session?.modifiedAtMs);
        expect(Number.isFinite(session?.createdAtMs)).toBe(true);
        expect(Number.isFinite(session?.modifiedAtMs)).toBe(true);
    });

    it("keeps the most recent file when several files share a session id", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "older.jsonl"), {
            id: "session-duplicate",
            messages: [{ role: "user", text: "older copy", timestamp: "2026-01-01T00:00:01.000Z" }],
            timestamp: "2026-01-01T00:00:00.000Z",
        });
        writeSessionFile(join(sessionDir, "newer.jsonl"), {
            id: "session-duplicate",
            messages: [{ role: "user", text: "newer copy", timestamp: "2026-02-01T00:00:01.000Z" }],
            timestamp: "2026-02-01T00:00:00.000Z",
        });

        const { logger, logs } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        const result = await catalog.list();
        expect(result.sessions).toHaveLength(1);
        expect(result.sessions[0]?.firstMessage).toBe("newer copy");
        expect(logs.some((log) => log.message === "duplicate session id")).toBe(true);

        const detail = await catalog.getById(sid("session-duplicate"));
        expect(detail?.session.firstMessage).toBe("newer copy");
    });

    it("migrates a v1 session to v3 in memory without changing the source file", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        const filePath = join(sessionDir, "legacy.jsonl");
        const content = buildSessionContent({
            id: "session-legacy",
            messages: [
                { role: "user", text: "legacy question" },
                { role: "assistant", text: "legacy answer" },
            ],
            timestamp: "2025-05-01T00:00:00.000Z",
            version: null,
        });
        // No trailing newline: the SDK loadEntriesFromFile() would append one on open.
        writeFileSync(filePath, content, "utf8");
        const before = {
            content: readFileSync(filePath, "utf8"),
            mtimeMs: statSync(filePath).mtimeMs,
            size: statSync(filePath).size,
        };

        const { logger } = createRecordingLogger();
        const detail = await createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir }).getById(
            sid("session-legacy"),
        );

        expect(detail).not.toBeNull();
        const entries = detail?.entries ?? [];
        expect(entries).toHaveLength(3);
        expect(entries[0]).toMatchObject({ id: "session-legacy", type: "session", version: 3 });

        const messageEntries = entries.filter((entry): entry is SessionMessageEntry => entry.type === "message");
        expect(messageEntries).toHaveLength(2);
        expect(messageEntries[0]?.parentId).toBeNull();
        expect(typeof messageEntries[0]?.id).toBe("string");
        expect(messageEntries[1]?.parentId).toBe(messageEntries[0]?.id);

        const after = {
            content: readFileSync(filePath, "utf8"),
            mtimeMs: statSync(filePath).mtimeMs,
            size: statSync(filePath).size,
        };
        expect(after).toEqual(before);
    });

    it("migrates v2 hook messages to custom messages in memory", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "v2.jsonl"), {
            id: "session-v2",
            messages: [{ role: "hookMessage", text: "hooked message" }],
            version: 2,
        });

        const { logger } = createRecordingLogger();
        const detail = await createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir }).getById(
            sid("session-v2"),
        );

        const entries = detail?.entries ?? [];
        expect(entries[0]).toMatchObject({ type: "session", version: 3 });
        expect(JSON.stringify(entries)).not.toContain("hookMessage");
    });

    it("returns null for unknown ids", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "alpha.jsonl"), { id: "session-alpha", messages: [] });

        const { logger } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        expect(await catalog.getById(sid("session-unknown"))).toBeNull();
        expect(await catalog.getById(sid("session-alpha"))).not.toBeNull();
    });

    it("skips and warns on session files whose header has an unusable id", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "bad-id.jsonl"), { id: "../bad", messages: [] });

        const { logger, logs } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        expect((await catalog.list()).sessions).toEqual([]);
        expect(logs.some((log) => log.message === "skipped session with an unusable id")).toBe(true);
    });

    it("refuses symbolic links that point outside the session root", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        const outsideDir = createTempDir("pivia-outside-");
        const outsideFile = join(outsideDir, "outside.jsonl");
        writeSessionFile(outsideFile, { id: "session-outside", messages: [{ role: "user", text: "secret" }] });
        symlinkSync(outsideFile, join(sessionDir, "escape.jsonl"));

        const { logger, logs } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        expect((await catalog.list()).sessions).toEqual([]);
        expect(await catalog.getById(sid("session-outside"))).toBeNull();
        expect(logs.some((log) => log.message === "skipped session outside the session root")).toBe(true);
    });

    it("ignores project directories that link outside the default session root", async () => {
        const agentDir = createTempDir("pivia-agent-");
        const outsideDir = createTempDir("pivia-outside-");
        writeSessionFile(join(outsideDir, "hidden.jsonl"), { id: "session-hidden", messages: [] });
        mkdirSync(join(agentDir, "sessions"), { recursive: true });
        symlinkSync(outsideDir, join(agentDir, "sessions", "-linked-project"));

        const { logger, logs } = createRecordingLogger();
        const catalog = createCatalog({ agentDir, logger });

        expect((await catalog.list()).sessions).toEqual([]);
        expect(logs.some((log) => log.message === "skipped project directory outside the session root")).toBe(true);
    });

    it("returns an empty list when the session root does not exist", async () => {
        const { logger } = createRecordingLogger();
        const agentDir = join(createTempDir("pivia-agent-"), "missing");
        const result = await createCatalog({ agentDir, logger }).list();

        expect(result.sessions).toEqual([]);
        expect(Number.isFinite(result.updatedAtMs)).toBe(true);
    });

    it("keeps a session whose header has a parent session", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "fork.jsonl"), {
            id: "session-fork",
            messages: [],
            parentSession: "/tmp/pivia-project/older.jsonl",
        });

        const { logger } = createRecordingLogger();
        const result = await createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir }).list();

        expect(result.sessions[0]?.hasParent).toBe(true);
    });

    it("orders sessions by file modification time when the header timestamp is unusable", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        const firstFile = join(sessionDir, "first.jsonl");
        const secondFile = join(sessionDir, "second.jsonl");
        writeSessionFile(firstFile, { id: "session-first", messages: [], timestamp: "invalid-time" });
        writeSessionFile(secondFile, { id: "session-second", messages: [], timestamp: "invalid-time" });
        utimesSync(firstFile, 1_700_000_000, 1_700_000_000);
        utimesSync(secondFile, 1_700_000_100, 1_700_000_100);

        const { logger } = createRecordingLogger();
        const result = await createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir }).list();

        expect(result.sessions.map((session) => session.id)).toEqual(["session-second", "session-first"]);
    });

    it("lists sessions across more project directories than the discovery concurrency limit", async () => {
        const agentDir = createTempDir("pivia-agent-");
        const sessionsRoot = join(agentDir, "sessions");
        const expectedIds: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            const id = `session-proj-${i}`;
            expectedIds.push(id);
            writeSessionFile(join(sessionsRoot, `-tmp-project-${i}`, `${id}.jsonl`), {
                cwd: `/tmp/project-${i}`,
                id,
                messages: [],
                timestamp: `2026-03-0${i + 1}T00:00:00.000Z`,
            });
        }

        const { logger } = createRecordingLogger();
        const result = await createCatalog({ agentDir, logger }).list();

        expect(result.sessions.map((session) => session.id)).toEqual([...expectedIds].reverse());
    });

    it("caches summaries by mtime/size, resolves indexed ids, refreshes on change, and prunes deleted files", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        const filePath = join(sessionDir, "cached.jsonl");
        writeSessionFile(filePath, {
            id: "session-cached",
            messages: [{ role: "user", text: "initial question", timestamp: "2026-03-01T00:00:01.000Z" }],
            timestamp: "2026-03-01T00:00:00.000Z",
        });

        const { logger } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        const firstList = await catalog.list();
        expect(firstList.sessions).toHaveLength(1);
        expect(firstList.sessions[0]?.messageCount).toBe(1);

        // Append a reply with a different size & mtime; resolveById must refresh single-file summary.
        writeSessionFile(filePath, {
            id: "session-cached",
            messages: [
                { role: "user", text: "initial question", timestamp: "2026-03-01T00:00:01.000Z" },
                { role: "assistant", text: "updated reply", timestamp: "2026-03-01T00:00:05.000Z" },
            ],
            name: "Updated Title",
            timestamp: "2026-03-01T00:00:00.000Z",
        });
        const resolved = await catalog.resolveById(sid("session-cached"));
        expect(resolved.kind).toBe("found");
        if (resolved.kind === "found") {
            expect(resolved.session.summary.messageCount).toBe(2);
            expect(resolved.session.summary.name).toBe("Updated Title");
            expect(resolved.session.sizeBytes).toBe(statSync(filePath).size);
        }

        // Deleting the file removes it on the next list() and makes resolveById return missing.
        rmSync(filePath);
        expect(await catalog.resolveById(sid("session-cached"))).toEqual({ kind: "missing" });
        expect((await catalog.list()).sessions).toEqual([]);
    });

    it("reports oversized persisted sessions without dropping them from list or misclassifying them as missing", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        const filePath = join(sessionDir, "oversized.jsonl");
        writeSessionFile(filePath, {
            id: "session-oversized",
            messages: [{ role: "user", text: "x".repeat(500) }],
        });
        const fileSize = statSync(filePath).size;

        const { logger, logs } = createRecordingLogger();
        const catalog = new SessionCatalog({
            agentDir: createTempDir("pivia-agent-"),
            cwd: sessionDir,
            env: {},
            logger,
            maxSessionFileBytes: 100,
            sessionDir,
        });

        expect((await catalog.list()).sessions.map((session) => session.id)).toEqual(["session-oversized"]);

        const firstResolution = await catalog.resolveById(sid("session-oversized"));
        expect(firstResolution).toMatchObject({ kind: "oversized", sizeBytes: fileSize });
        expect(logs.some((entry) => entry.message.includes("oversized"))).toBe(false);

        // Cached fast path must preserve the oversized classification without triggering a read warning.
        const secondResolution = await catalog.resolveById(sid("session-oversized"));
        expect(secondResolution).toMatchObject({ kind: "oversized", sizeBytes: fileSize });
        expect(logs.some((entry) => entry.message.includes("oversized"))).toBe(false);

        expect(await catalog.getById(sid("session-oversized"))).toBeNull();
        expect(logs.some((entry) => entry.message.includes("refused to read an oversized session file"))).toBe(true);
    });

    it("returns null entriesVersion for unmigrated v1/v2 files and slices v3 files by prefix anchor", async () => {
        const sessionDir = createTempDir("pivia-sessions-");
        writeSessionFile(join(sessionDir, "v1.jsonl"), {
            id: "session-v1",
            messages: [{ role: "user", text: "v1 question" }],
            version: null,
        });
        writeSessionFile(join(sessionDir, "v3.jsonl"), {
            id: "session-v3",
            messages: [
                { role: "user", text: "q1" },
                { role: "assistant", text: "a1" },
            ],
            version: 3,
        });

        const { logger } = createRecordingLogger();
        const catalog = createCatalog({ agentDir: createTempDir("pivia-agent-"), logger, sessionDir });

        const v1Detail = await catalog.getById(sid("session-v1"));
        expect(v1Detail?.entriesVersion).toBeNull();
        expect(v1Detail?.baseEntryCount).toBe(0);

        const v3Full = await catalog.getById(sid("session-v3"));
        expect(v3Full?.entriesVersion).toBe(catalog.entriesVersion);
        expect(v3Full?.baseEntryCount).toBe(0);
        expect(v3Full?.entries).toHaveLength(3);

        // Header-only anchor (afterCount = 1, afterEntryId = sessionId) slices messages after header.
        const fromHeader = await catalog.getById(sid("session-v3"), {
            afterCount: 1,
            afterEntryId: "session-v3",
            entriesVersion: catalog.entriesVersion,
        });
        expect(fromHeader?.baseEntryCount).toBe(1);
        expect(fromHeader?.entries).toHaveLength(2);

        // Entry-level anchor slices trailing entry only.
        const fromEntry0 = await catalog.getById(sid("session-v3"), {
            afterCount: 2,
            afterEntryId: "entry-0",
            entriesVersion: catalog.entriesVersion,
        });
        expect(fromEntry0?.baseEntryCount).toBe(2);
        expect(fromEntry0?.entries).toHaveLength(1);

        // Mismatched anchor falls back to full entries gracefully.
        const mismatched = await catalog.getById(sid("session-v3"), {
            afterCount: 2,
            afterEntryId: "wrong-id",
            entriesVersion: catalog.entriesVersion,
        });
        expect(mismatched?.baseEntryCount).toBe(0);
        expect(mismatched?.entries).toHaveLength(3);
    });
});
