import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Normalize a user-supplied path the way Pi does.
 *
 * Ported from Pi's `normalizePath`: a Windows shell drive path becomes a native Windows path, a
 * leading `~` expands to the home directory, and a `file:` URL becomes a filesystem path. The path
 * is not resolved or made absolute; Pi also leaves that to the caller.
 *
 * `platform` exists so tests can exercise the Windows rules on any host; it defaults to the running
 * platform, which is what production uses.
 */
export function normalizePath(input: string, platform: NodeJS.Platform = process.platform): string {
    const pathApi = pathApiOf(platform);
    const normalized = platform === "win32" ? normalizeWindowsShellPath(input) : input;

    if (normalized === "~") {
        return homedir();
    }
    if (normalized.startsWith("~/") || (platform === "win32" && normalized.startsWith("~\\"))) {
        return pathApi.join(homedir(), normalized.slice(2));
    }
    if (normalized.startsWith("file://")) {
        return fileURLToPath(normalized);
    }
    return normalized;
}

/**
 * Convert a Git Bash, MSYS, Cygwin, or WSL drive path to a Windows path.
 *
 * Ported from Pi's `normalizeWindowsShellPath`, so a session directory given as
 * `/c/Users/me/sessions`, `/mnt/c/Users/me/sessions`, or `/cygdrive/c/Users/me/sessions` resolves
 * to the same location the Pi CLI uses. A path that already uses backslashes, or a UNC path that
 * starts with `//`, is returned unchanged.
 */
function normalizeWindowsShellPath(filePath: string): string {
    if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) {
        return filePath;
    }
    const match = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(filePath);
    if (match === null) {
        return filePath;
    }
    const drive = match[1]?.toUpperCase() ?? "";
    const suffix = match[2]?.replaceAll("/", "\\");
    return `${drive}:\\${suffix ?? ""}`;
}

/** `node:path` rules for one platform, selected by argument so tests can simulate Windows. */
function pathApiOf(platform: NodeJS.Platform): typeof posix {
    return platform === "win32" ? win32 : posix;
}
