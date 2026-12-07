import type { DirectoryListResponse } from "@pivia/protocol";

import { buildEndpointUrl, fsHttpEndpoints } from "@pivia/protocol";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ServerApp } from "../http/app.ts";

import { buildApp } from "../app.ts";
import { AuthService } from "../auth/service.ts";
import { createLogger } from "../logger.ts";
import { createTestCatalog } from "../testing/catalog.ts";
import { createTestRegistry } from "../testing/registry.ts";

const silentLogger = createLogger({ level: "silent" });

describe("fs routes", () => {
    const apps: ServerApp[] = [];

    const makeApp = (rootDir: string): ServerApp => {
        const app = buildApp({
            auth: new AuthService({ kind: "disabled" }),
            catalog: createTestCatalog(),
            logger: silentLogger,
            registry: createTestRegistry(),
            rootDir,
        });
        apps.push(app);
        return app;
    };

    afterEach(async () => {
        for (const app of apps.splice(0)) {
            await app.close();
        }
    });

    /** Tree with two real directories, a file, and a link to a directory. */
    const createTree = (): string => {
        const root = mkdtempSync(join(tmpdir(), "pivia-fs-"));
        mkdirSync(join(root, "beta"));
        mkdirSync(join(root, "Alpha"));
        writeFileSync(join(root, "file.txt"), "");
        symlinkSync(join(root, "beta"), join(root, "link"));
        return root;
    };

    const list = (app: ServerApp, path?: string) =>
        app.inject({
            method: "GET",
            url: buildEndpointUrl(
                fsHttpEndpoints.fsDirectories,
                {},
                path === undefined ? undefined : new URLSearchParams({ path }),
            ),
        });

    it("lists the subdirectories of the root when the path is blank", async () => {
        const root = createTree();
        const response = await list(makeApp(root));

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            directories: ["Alpha", "beta", "link"],
            parent: dirname(await realpath(root)),
            path: await realpath(root),
            truncated: false,
        });
    });

    it("lists a named directory and reports its parent", async () => {
        const root = createTree();
        const response = await list(makeApp(root), join(root, "beta"));

        expect(response.json()).toEqual({
            directories: [],
            parent: await realpath(root),
            path: await realpath(join(root, "beta")),
            truncated: false,
        });
    });

    it("treats a blank path as the root", async () => {
        const root = createTree();
        const response = await list(makeApp(root), "   ");

        expect(response.statusCode).toBe(200);
        expect(response.json<DirectoryListResponse>().path).toBe(await realpath(root));
    });

    it("answers 404 for a missing directory", async () => {
        const root = createTree();
        const response = await list(makeApp(root), join(root, "missing"));

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ message: "The directory does not exist." });
    });

    it("answers 404 for a file", async () => {
        const root = createTree();
        const response = await list(makeApp(root), join(root, "file.txt"));

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ message: "The directory does not exist." });
    });

    it("rejects a query parameter the protocol does not declare", async () => {
        const root = createTree();
        const response = await makeApp(root).inject({
            method: "GET",
            url: buildEndpointUrl(fsHttpEndpoints.fsDirectories, {}, new URLSearchParams({ path: root, unknown: "1" })),
        });

        expect(response.statusCode).toBe(400);
    });

    it("caps a listing and reports that it is truncated", async () => {
        const root = mkdtempSync(join(tmpdir(), "pivia-fs-many-"));
        for (let index = 0; index < 1001; index += 1) {
            mkdirSync(join(root, `d${String(index).padStart(4, "0")}`));
        }

        const response = await list(makeApp(root));
        const body = response.json<DirectoryListResponse>();

        expect(body.directories).toHaveLength(1000);
        expect(body.directories[0]).toBe("d0000");
        expect(body.truncated).toBe(true);
    });
});
