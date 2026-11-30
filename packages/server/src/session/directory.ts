import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";

import { normalizePath } from "../fs/paths.ts";

/**
 * Environment variable that overrides the session directory.
 *
 * Pi builds the name from its `APP_NAME` (`PI_CODING_AGENT_SESSION_DIR` for the published CLI) and
 * exports neither the constant nor its reader, so the name is repeated here.
 */
const ENV_SESSION_DIR = "PI_CODING_AGENT_SESSION_DIR";

/** Session directories as Pi resolves them. */
export interface SessionRoot {
    /** Directory to pass to `SessionManager.listAll`; `undefined` keeps the SDK default root. */
    readonly listDir: string | undefined;
    /** Concrete directory a watcher must observe to see the same sessions. */
    readonly watchDir: string;
}

/**
 * Resolve the session root the way Pi does.
 *
 * Pi resolves `--session-dir`, then `PI_CODING_AGENT_SESSION_DIR` (normalized), then the
 * `sessionDir` setting, then `<agent dir>/sessions`. This server has no such flag, so the order
 * starts at the environment variable. An empty value counts as unset, while a value that is set
 * but unusable, such as one holding only spaces, still wins; the Pi CLI behaves the same way, and a
 * broken configuration should fail the same way instead of silently reading another directory.
 *
 * `SessionManager.listAll()` reads neither the variable nor the setting: it always scans
 * `<agent dir>/sessions` unless it is handed a directory. Passing the resolved directory
 * explicitly is therefore the only way to list exactly the sessions the Pi CLI would list.
 *
 * `watchDir` is always concrete because a watcher needs a path even when the SDK keeps its own
 * default.
 */
export function resolveSessionRoot(cwd: string): SessionRoot {
    const envDir = process.env[ENV_SESSION_DIR];
    const listDir = envDir ? normalizePath(envDir) : SettingsManager.create(cwd).getSessionDir();
    return { listDir, watchDir: listDir ?? join(getAgentDir(), "sessions") };
}
