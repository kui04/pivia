import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent, CompactionResult, FileEntry, SessionManager } from "@earendil-works/pi-coding-agent";

import { parseSessionId, type SessionId, type SessionModelInfo } from "@pivia/protocol";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type {
    ManagedExtensionBindings,
    ManagedPromptOptions,
    ManagedRuntime,
    ManagedSession,
    ManagedSessionState,
    RuntimeFactory,
    RuntimeFactoryInput,
    SessionRegistryLogger,
} from "../sessions/runtime.ts";

import { observeSessionManagerAppends } from "../sessions/pi-runtime.ts";

/** Handler installed by a test to control `prompt()` timing and failures. */
export type FakePromptHandler = (text: string, options: ManagedPromptOptions) => Promise<void>;

/** Fake factory plus the runtimes it created. */
export interface FakeRuntimeHarness {
    readonly factory: RuntimeFactory;
    find(sessionId: string): FakeRuntime | undefined;
    readonly inputs: RuntimeFactoryInput[];
    readonly runtimes: FakeRuntime[];
    readonly sessions: FakeSession[];
}

/** Options for {@link createFakeRuntimeHarness}. */
export interface FakeRuntimeHarnessOptions {
    /** Delay before a runtime is returned, to widen the concurrent-open window. */
    readonly delayMs?: number | undefined;
    /** Called after a session is constructed, before the runtime is returned. */
    readonly onCreate?: ((session: FakeSession, input: RuntimeFactoryInput) => void) | undefined;
}

/** Logger that records warnings so tests can assert diagnostics without writing to stderr. */
export interface RecordingLogger {
    readonly logger: SessionRegistryLogger;
    readonly warnings: Array<{ readonly message: string; readonly record: Record<string, unknown> }>;
}

/** Message fixture used to build session JSONL files without invoking the SDK. */
export interface SessionFixtureMessage {
    readonly role: "assistant" | "user";
    readonly text: string;
}

/** Options for {@link writeSessionFixture}. */
export interface SessionFixtureOptions {
    readonly cwd?: string;
    readonly messages?: readonly SessionFixtureMessage[];
    readonly name?: string;
    /** ISO timestamp for the header and every entry; defaults to `2026-04-01T00:00:00.000Z`. */
    readonly timestamp?: string;
}

/** Managed runtime wrapper that records disposal. */
export class FakeRuntime implements ManagedRuntime {
    disposeCalls = 0;
    /** Optional hook that simulates work a real runtime does during `session_shutdown`. */
    disposeHandler: ((session: FakeSession) => Promise<void>) | undefined;
    readonly session: FakeSession;

    constructor(session: FakeSession) {
        this.session = session;
    }

    async dispose(): Promise<void> {
        if (this.disposeHandler !== undefined) {
            await this.disposeHandler(this.session);
        }
        this.disposeCalls += 1;
        this.session.disposed = true;
    }
}

/** In-memory session used by registry and route tests instead of a real SDK session. */
export class FakeSession implements ManagedSession {
    abortCalls = 0;
    bindings: ManagedExtensionBindings | undefined;
    readonly compactCalls: Array<string | undefined> = [];
    disposed = false;
    readonly followUpCalls: Array<{ readonly images: unknown; readonly text: string }> = [];
    readonly promptCalls: Array<{ readonly options: ManagedPromptOptions; readonly text: string }> = [];
    reloadCalls = 0;
    readonly sessionId: SessionId;
    readonly steerCalls: Array<{ readonly images: unknown; readonly text: string }> = [];
    unsubscribeCalls = 0;
    private readonly cwd: string;
    private readonly listeners = new Set<(event: AgentSessionEvent) => void>();
    private name: null | string = null;

    private readonly sessionManager: SessionManager;
    private state: ManagedSessionState = defaultState();
    constructor(options: { cwd: string; sessionId: string; sessionManager: SessionManager }) {
        const parsedId = parseSessionId(options.sessionId);
        if (parsedId === null) {
            throw new Error(`Invalid fake session id: ${options.sessionId}`);
        }
        this.sessionId = parsedId;
        this.cwd = options.cwd;
        this.sessionManager = options.sessionManager;
    }
    abort(): Promise<void> {
        this.abortCalls += 1;
        return Promise.resolve();
    }
    appendUserMessage(text: string): string {
        return this.sessionManager.appendMessage({
            content: text,
            role: "user",
            timestamp: Date.now(),
        });
    }

    bindExtensions(bindings: ManagedExtensionBindings): Promise<void> {
        return this.bindExtensionsHandler(bindings);
    }

    bindExtensionsHandler: (bindings: ManagedExtensionBindings) => Promise<void> = (bindings) => {
        this.bindings = bindings;
        return Promise.resolve();
    };

    clearQueue(): { followUp: string[]; steering: string[] } {
        const steering = [...this.state.steeringMessages];
        const followUp = [...this.state.followUpMessages];
        this.setState({ followUpMessages: [], steeringMessages: [] });
        return { followUp, steering };
    }

    compact(customInstructions?: string): Promise<CompactionResult> {
        this.compactCalls.push(customInstructions);
        return Promise.resolve({
            details: undefined,
            firstKeptEntryId: "entry-0",
            summary: "fake compaction",
            tokensBefore: 1000,
        });
    }

    emit(event: AgentSessionEvent): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }

    followUp(text: string, images?: ImageContent[]): Promise<"handled" | "queued"> {
        this.followUpCalls.push({ images, text });
        return Promise.resolve("handled");
    }

    getAvailableModels(): readonly SessionModelInfo[] {
        return [this.state.model].filter((model): model is SessionModelInfo => model !== null);
    }

    getAvailableThinkingLevels(): readonly ThinkingLevel[] {
        return ["off", "minimal", "low", "medium", "high"];
    }

    getCwd(): string {
        return this.cwd;
    }

    getEntries(): readonly FileEntry[] {
        const header = this.sessionManager.getHeader();
        const entries = this.sessionManager.getEntries();
        return header === null ? entries : [header, ...entries];
    }

    getEntryCount(): number {
        const header = this.sessionManager.getHeader();
        return this.sessionManager.getEntryCount() + (header !== null ? 1 : 0);
    }

    getName(): null | string {
        return this.name;
    }

    getState(): ManagedSessionState {
        return this.state;
    }

    onEntryAppended(listener: () => void): () => void {
        return observeSessionManagerAppends(this.sessionManager, listener);
    }

    async prompt(text: string, options: ManagedPromptOptions): Promise<void> {
        this.promptCalls.push({ options, text });
        await this.promptHandler(text, options);
    }

    promptHandler: FakePromptHandler = (_text, options) => {
        options.preflightResult("started");
        return Promise.resolve();
    };

    reload(): Promise<void> {
        this.reloadCalls += 1;
        return Promise.resolve();
    }

    setModel(provider: string, modelId: string): Promise<SessionModelInfo> {
        const model = this.setModelHandler(provider, modelId);
        this.setState({ model });
        return Promise.resolve(model);
    }

    setModelHandler: (provider: string, modelId: string) => SessionModelInfo = (provider, modelId) => ({
        contextWindow: 200_000,
        id: modelId,
        name: `${provider}/${modelId}`,
        provider,
        reasoning: true,
    });

    setSessionName(name: string): void {
        this.name = name;
    }

    setState(patch: Partial<ManagedSessionState>): void {
        this.state = { ...this.state, ...patch };
    }

    setThinkingLevel(level: ThinkingLevel): void {
        this.setState({ thinkingLevel: level });
    }

    steer(text: string, images?: ImageContent[]): Promise<"handled" | "queued"> {
        this.steerCalls.push({ images, text });
        return Promise.resolve("queued");
    }

    subscribe(listener: (event: AgentSessionEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    waitForIdle(): Promise<void> {
        return Promise.resolve();
    }
}

/** Build a runtime factory that never contacts a model. */
export function createFakeRuntimeHarness(options: FakeRuntimeHarnessOptions = {}): FakeRuntimeHarness {
    const runtimes: FakeRuntime[] = [];
    const sessions: FakeSession[] = [];
    const inputs: RuntimeFactoryInput[] = [];

    const factory: RuntimeFactory = async (input) => {
        inputs.push(input);
        if (options.delayMs !== undefined && options.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }
        const session = new FakeSession({
            cwd: input.sessionManager.getCwd(),
            sessionId: input.sessionManager.getSessionId(),
            sessionManager: input.sessionManager,
        });
        options.onCreate?.(session, input);
        sessions.push(session);
        const runtime = new FakeRuntime(session);
        runtimes.push(runtime);
        return runtime;
    };

    return {
        factory,
        find: (sessionId) => runtimes.find((runtime) => runtime.session.sessionId === sessionId),
        inputs,
        runtimes,
        sessions,
    };
}

export function createRecordingLogger(): RecordingLogger {
    const warnings: Array<{ readonly message: string; readonly record: Record<string, unknown> }> = [];
    return {
        logger: {
            warn(record, message) {
                warnings.push({ message, record });
            },
        },
        warnings,
    };
}

/** Build a realistic assistant `message_update` event with cumulative snapshots attached. */
export function createTextDeltaEvent(delta: string, cumulativeText: string): AgentSessionEvent {
    const usage = {
        cacheRead: 0,
        cacheWrite: 0,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
        input: 10,
        output: 2,
        totalTokens: 12,
    };
    const message = {
        api: "fake",
        content: [{ text: cumulativeText, type: "text" }],
        model: "fake-model",
        provider: "fake",
        role: "assistant",
        stopReason: "stop",
        timestamp: 1,
        usage,
    };
    return {
        assistantMessageEvent: {
            contentIndex: 0,
            delta,
            partial: { ...message, content: [{ text: delta, type: "text" }] },
            type: "text_delta",
        },
        message,
        type: "message_update",
    } as unknown as AgentSessionEvent;
}

/** Write one v3 session file that `SessionCatalog` and `SessionManager.open` accept. */
export function writeSessionFixture(filePath: string, id: string, options: SessionFixtureOptions = {}): void {
    const timestamp = options.timestamp ?? "2026-04-01T00:00:00.000Z";
    const lines: string[] = [
        JSON.stringify({
            cwd: options.cwd ?? "/tmp/pivia-fake-project",
            id,
            timestamp,
            type: "session",
            version: 3,
        }),
    ];

    let parentId: null | string = null;
    let index = 0;
    for (const message of options.messages ?? []) {
        const entryId = `entry-${index}`;
        lines.push(
            JSON.stringify({
                id: entryId,
                message: {
                    content: message.text,
                    role: message.role,
                    timestamp: Date.parse(timestamp),
                },
                parentId,
                timestamp,
                type: "message",
            }),
        );
        parentId = entryId;
        index += 1;
    }

    if (options.name !== undefined) {
        lines.push(
            JSON.stringify({
                id: `entry-${index}`,
                name: options.name,
                parentId,
                timestamp,
                type: "session_info",
            }),
        );
    }

    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function defaultState(): ManagedSessionState {
    return {
        autoCompactionEnabled: true,
        contextUsage: null,
        followUpMessages: [],
        followUpMode: "one-at-a-time",
        isCompacting: false,
        isStreaming: false,
        messageCount: 0,
        model: {
            contextWindow: 200_000,
            id: "fake-model",
            name: "Fake Model",
            provider: "fake",
            reasoning: true,
        },
        routedModel: null,
        steeringMessages: [],
        steeringMode: "one-at-a-time",
        thinkingLevel: "medium",
    };
}
