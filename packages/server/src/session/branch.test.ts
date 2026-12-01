import { SessionManager } from "@earendil-works/pi-coding-agent";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { createSessionFixture, type SessionFixture } from "../testing/session.ts";
import { branchSession } from "./branch.ts";

const cleanupDirs: string[] = [];

function createFixture(content = "hello"): SessionFixture {
    const fixture = createSessionFixture(content);
    cleanupDirs.push(dirname(fixture.sessionDir));
    return fixture;
}

afterAll(() => {
    for (const dir of cleanupDirs.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("branchSession", () => {
    it("returns not-found when no file holds the session", async () => {
        const outcome = await branchSession({
            id: "missing",
            openFile: () => null,
            rememberFile: () => Promise.resolve(),
            request: {},
        });

        expect(outcome).toEqual({ kind: "not-found" });
    });

    it("returns empty for a session without entries", async () => {
        const fixture = createFixture();
        const empty = SessionManager.create(fixture.cwd, fixture.sessionDir);

        const outcome = await branchSession({
            id: empty.getSessionId(),
            openFile: () => empty,
            rememberFile: () => Promise.resolve(),
            request: {},
        });

        expect(outcome).toEqual({ kind: "empty" });
    });

    it("returns empty when branching before the first user message", async () => {
        const fixture = createFixture();
        const manager = SessionManager.open(fixture.path, fixture.sessionDir);
        const first = manager.getEntries()[0];
        if (first === undefined) {
            throw new Error("The fixture session holds no entry.");
        }

        const outcome = await branchSession({
            id: fixture.id,
            openFile: () => manager,
            rememberFile: () => Promise.resolve(),
            request: { entryId: first.id, position: "before" },
        });

        expect(outcome).toEqual({ kind: "empty" });
    });

    it("returns invalid for an unknown entry or branching before a non-user entry", async () => {
        const fixture = createFixture();
        const manager = SessionManager.open(fixture.path, fixture.sessionDir);
        const customId = manager.appendCustomEntry("note");

        const missingOutcome = await branchSession({
            id: fixture.id,
            openFile: () => manager,
            rememberFile: () => Promise.resolve(),
            request: { entryId: "unknown", position: "at" },
        });
        const nonUserOutcome = await branchSession({
            id: fixture.id,
            openFile: () => manager,
            rememberFile: () => Promise.resolve(),
            request: { entryId: customId, position: "before" },
        });

        expect(missingOutcome).toEqual({ kind: "invalid", message: "The session has no such entry." });
        expect(nonUserOutcome).toEqual({
            kind: "invalid",
            message: "A branch before an entry needs a user message.",
        });
    });

    it("clones at the current leaf by default and records the created file", async () => {
        const fixture = createFixture("first");
        const remembered: Array<{ id: string; path: string }> = [];

        const outcome = await branchSession({
            id: fixture.id,
            openFile: () => SessionManager.open(fixture.path, fixture.sessionDir),
            rememberFile: (id, path) => {
                remembered.push({ id, path });
                return Promise.resolve();
            },
            request: {},
        });

        expect(outcome.kind).toBe("created");
        if (outcome.kind === "created") {
            expect(outcome.response.selectedText).toBeNull();
            expect(outcome.response.sessionId).not.toBe(fixture.id);
            expect(remembered).toHaveLength(1);
            expect(remembered[0]?.id).toBe(outcome.response.sessionId);
        }
    });

    it("branches before a later user message and returns its text", async () => {
        const fixture = createFixture("first");
        const manager = SessionManager.open(fixture.path, fixture.sessionDir);
        manager.appendMessage({ content: "second", role: "user", timestamp: Date.now() });
        const [first, second] = manager.getEntries();
        if (first === undefined || second === undefined) {
            throw new Error("The fixture session holds fewer entries than expected.");
        }
        const remembered: Array<{ id: string; path: string }> = [];

        const outcome = await branchSession({
            id: fixture.id,
            openFile: () => SessionManager.open(fixture.path, fixture.sessionDir),
            rememberFile: (id, path) => {
                remembered.push({ id, path });
                return Promise.resolve();
            },
            request: { entryId: second.id, position: "before" },
        });

        expect(outcome.kind).toBe("created");
        if (outcome.kind === "created") {
            expect(outcome.response.selectedText).toBe("second");
            const branchPath = remembered[0]?.path;
            if (branchPath === undefined) {
                throw new Error("Expected the branched session path to be recorded.");
            }
            const branched = SessionManager.open(branchPath, fixture.sessionDir);
            expect(branched.getEntry(first.id)).toBeDefined();
            expect(branched.getEntry(second.id)).toBeUndefined();
        }
    });
});
