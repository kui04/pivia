import type { DirectoryListResponse } from "@pivia/protocol";

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { SessionCatalog } from "../sessions/catalog.ts";

describe("fs routes", () => {
    const apps: ReturnType<typeof buildApp>[] = [];
    const tempDirs: string[] = [];

    afterEach(async () => {
        let app = apps.pop();
        while (app !== undefined) {
            await app.close();
            app = apps.pop();
        }
        let dir = tempDirs.pop();
        while (dir !== undefined) {
            rmSync(dir, { force: true, recursive: true });
            dir = tempDirs.pop();
        }
    });

    function createFixture() {
        const root = mkdtempSync(join(tmpdir(), "pivia-fs-routes-"));
        tempDirs.push(root);
        const browseRoot = join(root, "browse");
        mkdirSync(join(browseRoot, "Beta"), { recursive: true });
        mkdirSync(join(browseRoot, "alpha"), { recursive: true });
        mkdirSync(join(browseRoot, ".hidden"), { recursive: true });
        writeFileSync(join(browseRoot, "notes.txt"), "hello", "utf8");
        const linkedDir = join(root, "linked-target");
        mkdirSync(linkedDir, { recursive: true });
        symlinkSync(linkedDir, join(browseRoot, "symlink-dir"));
        symlinkSync(join(root, "dangling"), join(browseRoot, "broken-link"));

        const sessionDir = join(root, "sessions");
        mkdirSync(sessionDir, { recursive: true });
        const logger = createLogger({ level: "silent" });
        const catalog = new SessionCatalog({ agentDir: root, cwd: root, env: {}, logger, sessionDir });
        const app = buildApp({
            auth: { password: "secret" },
            logger,
            sessions: catalog,
        });
        apps.push(app);
        return {
            app,
            authHeaders: { authorization: "Bearer secret" },
            browseRoot: realpathSync(browseRoot),
            root: realpathSync(root),
        };
    }

    it("requires auth and lists sorted subdirectories with parent navigation", async () => {
        const fixture = createFixture();

        const unauthenticated = await fixture.app.inject({
            method: "GET",
            url: "/api/fs/directories",
        });
        expect(unauthenticated.statusCode).toBe(401);

        const defaultRes = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: "/api/fs/directories",
        });
        expect(defaultRes.statusCode).toBe(200);
        expect(defaultRes.json<DirectoryListResponse>().path).toBe(realpathSync(process.cwd()));

        const listRes = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: `/api/fs/directories?path=${encodeURIComponent(fixture.browseRoot)}`,
        });
        expect(listRes.statusCode).toBe(200);
        expect(listRes.json<DirectoryListResponse>()).toEqual({
            directories: [".hidden", "alpha", "Beta", "symlink-dir"],
            parent: dirname(fixture.browseRoot),
            path: fixture.browseRoot,
            truncated: false,
        });

        const rootRes = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: `/api/fs/directories?path=${encodeURIComponent("/")}`,
        });
        expect(rootRes.statusCode).toBe(200);
        expect(rootRes.json<DirectoryListResponse>().parent).toBeNull();
    });

    it("caps a large directory listing and reports truncation", async () => {
        const fixture = createFixture();
        const large = join(fixture.root, "large");
        mkdirSync(large, { recursive: true });
        for (let index = 0; index < 1001; index += 1) {
            mkdirSync(join(large, `dir-${String(index).padStart(4, "0")}`));
        }

        const res = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: `/api/fs/directories?path=${encodeURIComponent(large)}`,
        });
        expect(res.statusCode).toBe(200);
        const listing = res.json<DirectoryListResponse>();
        expect(listing.truncated).toBe(true);
        expect(listing.directories).toHaveLength(1000);
        expect(listing.directories.at(-1)).toBe("dir-0999");
    });

    it("rejects relative, missing, and non-directory paths", async () => {
        const fixture = createFixture();

        const relative = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: "/api/fs/directories?path=relative/dir",
        });
        expect(relative.statusCode).toBe(400);
        expect(relative.json()).toMatchObject({ error: "invalid_request" });

        const missing = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: `/api/fs/directories?path=${encodeURIComponent(join(fixture.root, "missing"))}`,
        });
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toMatchObject({ error: "directory_not_found" });

        const filePath = join(fixture.browseRoot, "notes.txt");
        const notDir = await fixture.app.inject({
            headers: fixture.authHeaders,
            method: "GET",
            url: `/api/fs/directories?path=${encodeURIComponent(filePath)}`,
        });
        expect(notDir.statusCode).toBe(400);
        expect(notDir.json()).toMatchObject({ error: "invalid_request" });
    });
});
