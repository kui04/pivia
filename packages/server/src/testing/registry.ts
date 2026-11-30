import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionRegistryOptions } from "../session/registry.ts";

import { createLogger } from "../logger.ts";
import { SessionRegistry } from "../session/registry.ts";

/** Empty global config directory shared by test registries, so nothing reads a developer setting. */
const EMPTY_AGENT_DIR = mkdtempSync(join(tmpdir(), "pivia-test-agent-"));

const SILENT_LOGGER = createLogger({ level: "silent" });

/** Registry that hosts nothing, with a silent logger unless the test overrides it. */
export function createTestRegistry(options: Partial<SessionRegistryOptions> = {}): SessionRegistry {
    return new SessionRegistry({
        agentDir: EMPTY_AGENT_DIR,
        locate: () => undefined,
        logger: SILENT_LOGGER,
        publishFacts: () => {},
        rememberFile: () => Promise.resolve(),
        ...options,
    });
}
