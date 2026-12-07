import type { CredentialStore, Model } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/compat";

import { Agent } from "@earendil-works/pi-agent-core";
import { registerFauxProvider, streamSimple } from "@earendil-works/pi-ai/compat";
import {
    AgentSession,
    convertToLlm,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export { fauxAssistantMessage } from "@earendil-works/pi-ai/compat";

/** Key the faux provider accepts; it travels in the runtime config, not in a credential store. */
const FAUX_API_KEY = "faux-key";

/** Context window of the faux model, in tokens. */
const FAUX_CONTEXT_WINDOW = 8192;

/** Store that holds nothing: the faux provider carries its key in the runtime config. */
const EMPTY_CREDENTIALS: CredentialStore = {
    delete: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    modify: (_providerId, fn) => fn(undefined),
    read: () => Promise.resolve(undefined),
};

/** A real session whose model answers from a script. */
export interface FauxSession {
    readonly model: Model<string>;
    readonly session: AgentSession;
    readonly sessionManager: SessionManager;
    /** Replace the remaining script; a run consumes one response per request. */
    setResponses(responses: readonly FauxResponseStep[]): void;
}

/** Options for {@link createFauxSession}. */
export interface FauxSessionOptions {
    /** Scripted responses; more can be handed over later through `setResponses`. */
    readonly responses?: readonly FauxResponseStep[] | undefined;
    /** Stream speed; slow a run down so a test can observe it while it is still open. */
    readonly tokensPerSecond?: number | undefined;
}

/** Directories and identity of one throwaway session on disk. */
export interface SessionFixture {
    /** Empty global config directory, so the SDK reads no developer setting or extension. */
    readonly agentDir: string;
    readonly cwd: string;
    readonly id: string;
    /** File of the persisted session. */
    readonly path: string;
    readonly sessionDir: string;
}

/** Paths of one temporary project tree. */
interface IsolatedProject {
    readonly agentDir: string;
    readonly cwd: string;
    readonly sessionDir: string;
}

/**
 * Open a session that needs no network, no API key, and no developer configuration.
 *
 * The arrangement follows the Pi test suite: a registered faux provider supplies both the model and
 * the stream function, and the SDK runs unmodified around them. The suite's own harness reaches
 * into `AuthStorage` and the in-memory models store, which the published package does not export,
 * so this one hands `ModelRuntime` an empty credential store and `modelsPath: null` instead.
 *
 * The model reports an empty system prompt and no tools, so a scripted reply is the whole run.
 */
export async function createFauxSession(options: FauxSessionOptions = {}): Promise<FauxSession> {
    const project = createIsolatedProject();

    const faux = registerFauxProvider({
        models: [{ contextWindow: FAUX_CONTEXT_WINDOW, id: "faux", name: "Faux", reasoning: false }],
        ...(options.tokensPerSecond === undefined ? {} : { tokensPerSecond: options.tokensPerSecond }),
    });
    faux.setResponses([...(options.responses ?? [])]);
    const model = faux.getModel();

    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
        agentDir: project.agentDir,
        cwd: project.cwd,
        settingsManager,
    });
    await resourceLoader.reload();

    const modelRuntime = await ModelRuntime.create({
        allowModelNetwork: false,
        credentials: EMPTY_CREDENTIALS,
        modelsPath: null,
    });
    modelRuntime.registerProvider(model.provider, {
        api: faux.api,
        apiKey: FAUX_API_KEY,
        baseUrl: model.baseUrl,
        models: faux.models.map((registered) => ({
            api: registered.api,
            baseUrl: registered.baseUrl,
            contextWindow: registered.contextWindow,
            cost: registered.cost,
            id: registered.id,
            input: registered.input,
            maxTokens: registered.maxTokens,
            name: registered.name,
            reasoning: registered.reasoning,
        })),
    });

    const agent = new Agent({
        convertToLlm,
        getApiKey: () => FAUX_API_KEY,
        initialState: { model, systemPrompt: "", tools: [] },
        streamFn: streamSimple,
    });
    const sessionManager = SessionManager.inMemory(project.cwd);
    const session = new AgentSession({
        agent,
        cwd: project.cwd,
        modelRuntime,
        resourceLoader,
        sessionManager,
        settingsManager,
    });

    return {
        model,
        session,
        sessionManager,
        setResponses: (responses) => {
            faux.setResponses([...responses]);
        },
    };
}

/**
 * Create a real session file that holds one user message.
 *
 * The SDK writes a session file only once a conversation starts, so the fixture appends a message
 * before it reads the path back. A large `content` makes the transcript exceed the inline size a
 * socket message may carry.
 */
export function createSessionFixture(content = "hello"): SessionFixture {
    const project = createIsolatedProject();
    const manager = SessionManager.create(project.cwd, project.sessionDir);
    manager.appendMessage({ content, role: "user", timestamp: Date.now() });
    const path = manager.getSessionFile();
    if (path === undefined) {
        throw new Error("The fixture session was not persisted.");
    }
    return {
        agentDir: project.agentDir,
        cwd: project.cwd,
        id: manager.getSessionId(),
        path,
        sessionDir: project.sessionDir,
    };
}

/**
 * Create one temporary project tree.
 *
 * The SDK reads `~/.pi/agent` and the project's `.pi` directory by default, so a fixture that
 * points both at a temporary tree stays off the developer's settings and extensions.
 */
function createIsolatedProject(): IsolatedProject {
    const root = mkdtempSync(join(tmpdir(), "pivia-session-"));
    const project = {
        agentDir: join(root, "agent"),
        cwd: join(root, "project"),
        sessionDir: join(root, "sessions"),
    };
    for (const directory of [project.agentDir, project.cwd, project.sessionDir]) {
        mkdirSync(directory, { recursive: true });
    }
    return project;
}
