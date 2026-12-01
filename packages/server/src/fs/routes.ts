import type { DirectoryListResponse } from "@pivia/protocol";

import { fsHttpEndpoints } from "@pivia/protocol";
import { readdir, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ServerApp } from "../http/app.ts";

import { sendApiError } from "../http/errors.ts";
import { normalizePath } from "./paths.ts";

/** Largest number of subdirectory names one listing returns. */
const MAX_LISTED_DIRECTORIES = 1000;

/** Symlinks whose targets are checked at once; one listing must not open one stat per link. */
const SYMLINK_STAT_CONCURRENCY = 8;

/** Options for {@link registerFsRoutes}. */
export interface FsRoutesOptions {
    /** Directory a request without a path lists; defaults to the server working directory. */
    readonly rootDir?: string | undefined;
}

/**
 * Register the directory picker's listing endpoint.
 *
 * The route answers with names only: a client asks again when the user enters a directory, so one
 * response never has to describe a whole tree. Only real directories and symlinks that resolve to
 * one are listed, because a picker entry the user cannot enter is noise.
 *
 * A path that does not resolve to a directory answers `404`: a blank path already means "the server
 * working directory", so a caller that names a path means it.
 */
export function registerFsRoutes(app: ServerApp, options: FsRoutesOptions = {}): void {
    const rootDir = options.rootDir ?? process.cwd();

    app.get(
        fsHttpEndpoints.fsDirectories.path,
        { schema: fsHttpEndpoints.fsDirectories.schema },
        async (request, reply): Promise<DirectoryListResponse | undefined> => {
            const requested = request.query.path?.trim() ?? "";
            const target = requested === "" ? rootDir : normalizePath(requested);

            let resolved: string;
            try {
                resolved = await realpath(target);
                if (!(await stat(resolved)).isDirectory()) {
                    sendApiError(reply, 404, "The directory does not exist.");
                    return undefined;
                }
            } catch (error) {
                const status = errorStatusOf(error);
                if (status !== undefined) {
                    sendApiError(reply, status, "The directory does not exist.");
                    return undefined;
                }
                request.log.error({ err: error, path: target }, "failed to resolve a directory");
                sendApiError(reply, 500, "Internal server error.");
                return undefined;
            }

            let names: string[];
            try {
                names = await collectSubdirectories(resolved);
            } catch (error) {
                const status = errorStatusOf(error);
                if (status !== undefined) {
                    sendApiError(reply, status, "The directory cannot be read.");
                    return undefined;
                }
                request.log.error({ err: error, path: resolved }, "failed to list a directory");
                sendApiError(reply, 500, "Internal server error.");
                return undefined;
            }

            const parent = dirname(resolved);
            return {
                directories: names.slice(0, MAX_LISTED_DIRECTORIES),
                parent: parent === resolved ? null : parent,
                path: resolved,
                truncated: names.length > MAX_LISTED_DIRECTORIES,
            };
        },
    );
}

/**
 * Names of the immediate subdirectories, sorted the way a picker shows them.
 *
 * Symlink targets are checked in bounded batches so a directory full of links cannot open one
 * request per link.
 */
async function collectSubdirectories(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const directories: string[] = [];
    const symlinks: string[] = [];
    for (const entry of entries) {
        if (entry.isDirectory()) {
            directories.push(entry.name);
        } else if (entry.isSymbolicLink()) {
            symlinks.push(entry.name);
        }
    }

    for (let start = 0; start < symlinks.length; start += SYMLINK_STAT_CONCURRENCY) {
        const batch = symlinks.slice(start, start + SYMLINK_STAT_CONCURRENCY);
        const results = await Promise.all(batch.map(async (name) => await isDirectoryLink(directory, name)));
        for (let index = 0; index < batch.length; index += 1) {
            const name = batch[index];
            if (name !== undefined && results[index] === true) {
                directories.push(name);
            }
        }
    }

    return directories.sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" }));
}

/**
 * Map the filesystem error codes a caller can cause onto the status that describes them.
 *
 * A code outside this list is a fault of the server rather than of the request, so the caller logs
 * it instead of publishing it.
 */
function errorStatusOf(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null || !("code" in error)) {
        return undefined;
    }
    const code = error.code;
    if (typeof code !== "string") {
        return undefined;
    }
    switch (code) {
        case "EACCES":
        case "EPERM":
            return 403;
        case "ENOENT":
        case "ENOTDIR":
            return 404;
        default:
            return undefined;
    }
}

/** True when a symlink resolves to a directory; a broken or unreadable link is not one. */
async function isDirectoryLink(directory: string, name: string): Promise<boolean> {
    try {
        return (await stat(join(directory, name))).isDirectory();
    } catch {
        return false;
    }
}
