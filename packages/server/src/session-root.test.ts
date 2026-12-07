import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveSessionRoot } from "./session-root.ts";

/** Pi derives both names from its app name; tests set them before the resolver reads them. */
const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const ENV_SESSION_DIR = "PI_CODING_AGENT_SESSION_DIR";

const roots: string[] = [];
const savedEnv = new Map<string, string | undefined>();

function makeRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), "pivia-session-dir-test-"));
    roots.push(dir);
    return dir;
}

function setEnv(name: string, value: string | undefined): void {
    if (value === undefined) {
        delete process.env[name];
        return;
    }
    process.env[name] = value;
}

beforeEach(() => {
    for (const name of [ENV_AGENT_DIR, ENV_SESSION_DIR]) {
        savedEnv.set(name, process.env[name]);
        delete process.env[name];
    }
});

afterEach(() => {
    for (const [name, value] of savedEnv) {
        setEnv(name, value);
    }
    savedEnv.clear();
    for (const dir of roots.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("resolveSessionRoot", () => {
    it("uses the session directory from the environment", () => {
        const sessions = makeRoot();
        process.env[ENV_SESSION_DIR] = sessions;

        expect(resolveSessionRoot(makeRoot())).toEqual({ listDir: sessions, watchDir: sessions });
    });

    it("expands a leading tilde in the environment value", () => {
        process.env[ENV_SESSION_DIR] = "~/pivia-sessions";

        expect(resolveSessionRoot(makeRoot()).listDir).toBe(join(homedir(), "pivia-sessions"));
    });

    it("falls back to the agent directory when nothing is configured", () => {
        const agentDir = makeRoot();
        process.env[ENV_AGENT_DIR] = agentDir;

        expect(resolveSessionRoot(makeRoot())).toEqual({
            listDir: undefined,
            watchDir: join(agentDir, "sessions"),
        });
    });

    it("reads the sessionDir setting from the global settings file", () => {
        const agentDir = makeRoot();
        const configured = makeRoot();
        process.env[ENV_AGENT_DIR] = agentDir;
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: configured }));

        expect(resolveSessionRoot(makeRoot())).toEqual({ listDir: configured, watchDir: configured });
    });

    it("normalizes the environment value like Pi", () => {
        process.env[ENV_SESSION_DIR] = "file:///tmp/pivia-sessions";

        expect(resolveSessionRoot(makeRoot())).toEqual({
            listDir: "/tmp/pivia-sessions",
            watchDir: "/tmp/pivia-sessions",
        });
    });

    it("falls back when the environment value is empty", () => {
        const agentDir = makeRoot();
        process.env[ENV_AGENT_DIR] = agentDir;
        process.env[ENV_SESSION_DIR] = "";

        expect(resolveSessionRoot(makeRoot()).listDir).toBeUndefined();
    });

    it("prefers the environment over the setting", () => {
        const agentDir = makeRoot();
        const configured = makeRoot();
        const fromEnv = makeRoot();
        process.env[ENV_AGENT_DIR] = agentDir;
        process.env[ENV_SESSION_DIR] = fromEnv;
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: configured }));

        expect(resolveSessionRoot(makeRoot()).listDir).toBe(fromEnv);
    });
});
