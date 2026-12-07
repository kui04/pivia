import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionCatalogOptions } from "../workspace/catalog.ts";

import { createLogger } from "../logger.ts";
import { SessionCatalog } from "../workspace/catalog.ts";

/** Empty directory shared by test catalogs, so no test ever scans the developer's sessions. */
const EMPTY_SESSION_DIR = mkdtempSync(join(tmpdir(), "pivia-test-sessions-"));

const SILENT_LOGGER = createLogger({ level: "silent" });

/** Catalog over an empty session directory, with a silent logger unless the test overrides it. */
export function createTestCatalog(options: Partial<SessionCatalogOptions> = {}): SessionCatalog {
    return new SessionCatalog({ listDir: EMPTY_SESSION_DIR, logger: SILENT_LOGGER, ...options });
}
