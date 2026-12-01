import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
    AgentSession,
    AgentSessionEvent,
    AgentSessionRuntime,
    ContextUsage,
    CreateAgentSessionRuntimeFactory,
    ExtensionCommandContextActions,
    ExtensionError,
    RpcExtensionUIRequest,
    SessionManager,
} from "@earendil-works/pi-coding-agent";
import type {
    SessionConfig,
    SessionEntriesVersion,
    SessionExtensionError,
    SessionId,
    SessionState,
    SessionTranscript,
    SessionTranscriptQuery,
} from "@pivia/protocol";

import {
    createAgentSessionFromServices,
    createAgentSessionRuntime,
    createAgentSessionServices,
    createCodemodeExtension,
    createMcpExtension,
    createToolSearchExtension,
    CURRENT_SESSION_VERSION,
    VERSION,
} from "@earendil-works/pi-coding-agent";
import { SESSION_TRANSCRIPT_INLINE_MAX_BYTES } from "@pivia/protocol";

import { observeSessionAppends } from "./appends.ts";
import { SessionUiBridge } from "./ui.ts";
import { toSessionConfig, toSessionEntries, toSessionState, toSessionTranscript } from "./wire/index.ts";

/**
 * Version of the entry shapes this server produces.
 *
 * A client caches entries under this value and replaces its transcript when it changes, which
 * happens when a Pi upgrade changes entry shapes even though the file format version did not.
 */
export const SESSION_ENTRIES_VERSION: SessionEntriesVersion = `${CURRENT_SESSION_VERSION}:${VERSION}`;

/** Options for {@link SessionRuntime.open}. */
export interface OpenSessionRuntimeOptions {
    /** Global config directory the session reads settings, credentials, and extensions from. */
    readonly agentDir: string;
    /** Working directory of the session. */
    readonly cwd: string;
    readonly hooks?: SessionRuntimeHooks | undefined;
    /** Session storage the runtime owns from here. */
    readonly manager: SessionManager;
}

/** What a {@link SessionRuntime} reports to its subscribers. */
export type SessionRuntimeEvent =
    | { readonly error: SessionExtensionError; readonly type: "extension-error" }
    | { readonly event: AgentSessionEvent; readonly type: "agent" }
    | { readonly id: string; readonly type: "ui-resolved" }
    | { readonly request: RpcExtensionUIRequest; readonly type: "ui-request" }
    | { readonly sessionId: SessionId; readonly type: "replaced" }
    | { readonly state: SessionState; readonly type: "state" }
    | { readonly transcript: SessionTranscript; readonly type: "transcript" }
    | { readonly type: "closed" };

/**
 * Events that carry one piece of an update already announced, such as a text delta.
 *
 * They arrive many times per second and cannot change the transcript or the state, so the runtime
 * does not schedule a flush for them.
 */
const STREAM_DELTA_EVENTS: ReadonlySet<AgentSessionEvent["type"]> = new Set([
    "bash_execution_update",
    "message_update",
    "tool_execution_update",
]);

/** Side channels a {@link SessionRuntime} reports to its owner. */
export interface SessionRuntimeHooks {
    /** An extension handler threw. */
    readonly extensionError?: ((error: ExtensionError) => void) | undefined;
    /** A subscriber threw while handling one event. */
    readonly listenerError?: ((error: unknown) => void) | undefined;
    /** An extension asked to close this session. */
    readonly shutdownRequested?: (() => void) | undefined;
    /** An extension asked to switch to another session file; the owner decides whether it is free. */
    readonly switchRequest?: SessionSwitchHandler | undefined;
}
/** Handles an extension request to switch this runtime to another session file. */
export type SessionSwitchHandler = (path: string, options?: SwitchSessionOptions) => Promise<{ cancelled: boolean }>;

/** Options of one runtime operation, taken from the SDK so they cannot drift. */
type ForkOptions = Parameters<AgentSessionRuntime["fork"]>[1];

type NewSessionOptions = Parameters<AgentSessionRuntime["newSession"]>[0];

type SwitchSessionOptions = Parameters<AgentSessionRuntime["switchSession"]>[1];

/**
 * One hosted Pi session.
 *
 * The runtime is a stable slot: an extension may replace the conversation inside it, and
 * subscribers keep receiving events across that replacement. The owner (the registry) decides when
 * the slot is released and re-registers the new session id.
 */
export class SessionRuntime {
    /** True when the session has no run, compaction, retry, or queued continuation left. */
    get isIdle(): boolean {
        return this.#session.isIdle;
    }

    /**
     * Assistant reply the current run is still streaming, or `null` when nothing is open.
     *
     * The SDK keeps growing this message's content blocks while the reply streams, so the snapshot
     * builder must serialize it at the moment it sends, not cache it.
     */
    get liveMessage(): AssistantMessage | null {
        return this.#liveMessage;
    }

    /**
     * The current SDK session.
     *
     * Collaborators that need SDK-only access, such as the model list, read it here. The runtime
     * owns its lifetime, and the object changes after a replacement.
     */
    get session(): AgentSession {
        return this.#session;
    }

    /** Session id this runtime currently holds; it changes after an extension replaces the session. */
    get sessionId(): SessionId {
        return this.#session.sessionId;
    }

    /**
     * Extension UI bridge of this runtime.
     *
     * The bridge holds the dialogs that wait for an answer and the chrome an extension set, and it
     * publishes both as {@link SessionRuntimeEvent}s. The runtime owns it, so a replacement cannot
     * leave a dialog of the previous session waiting.
     */
    get ui(): SessionUiBridge {
        return this.#ui;
    }

    #disposed = false;
    #entryCount = 0;
    #flushScheduled = false;
    readonly #hooks: SessionRuntimeHooks;
    #lastStateJson = "";
    #leafId: null | string = null;
    readonly #listeners = new Set<(event: SessionRuntimeEvent) => void>();
    #liveMessage: AssistantMessage | null = null;
    readonly #runtime: AgentSessionRuntime;
    #session: AgentSession;
    readonly #ui: SessionUiBridge;
    #usage: ContextUsage | undefined;
    #usageKey = "";

    private constructor(runtime: AgentSessionRuntime, options: OpenSessionRuntimeOptions) {
        this.#runtime = runtime;
        this.#hooks = options.hooks ?? {};
        this.#ui = new SessionUiBridge({
            onEvent: (event) => {
                if (event.type === "request") {
                    this.#emit({ request: event.request, type: "ui-request" });
                    return;
                }
                this.#emit({ id: event.id, type: "ui-resolved" });
            },
        });
        this.#session = runtime.session;
        this.#watch(runtime.session);

        // A replacement tears the old session down. Drop its subscription with it and clear the
        // extension chrome, because the new session starts without any.
        runtime.setBeforeSessionInvalidate(() => {
            this.#unwatch();
            this.#ui.reset();
        });
        runtime.setRebindSession(async (session) => {
            this.#watch(session);
            await this.#bind(session);
            this.#emit({ sessionId: session.sessionId, type: "replaced" });
        });
    }

    /**
     * Open one session and bind its extensions.
     *
     * The factory adds Pi's built-in codemode, tool search, and MCP extensions, which the SDK does
     * not load for embedded sessions. Subscriptions are established before binding, because a
     * `session_start` handler can already append entries.
     *
     * @throws when the SDK cannot build the services, create the session, or bind extensions.
     */
    static async open(options: OpenSessionRuntimeOptions): Promise<SessionRuntime> {
        const createRuntime: CreateAgentSessionRuntimeFactory = async ({
            agentDir,
            cwd,
            sessionManager,
            sessionStartEvent,
        }) => {
            const services = await createAgentSessionServices({
                agentDir,
                cwd,
                resourceLoaderOptions: {
                    extensionFactories: [createCodemodeExtension(), createToolSearchExtension(), createMcpExtension()],
                },
            });
            const created = await createAgentSessionFromServices({
                services,
                sessionManager,
                ...(sessionStartEvent === undefined ? {} : { sessionStartEvent }),
            });
            return { ...created, diagnostics: services.diagnostics, services };
        };

        const runtime = await createAgentSessionRuntime(createRuntime, {
            agentDir: options.agentDir,
            cwd: options.cwd,
            sessionManager: options.manager,
        });
        const sessionRuntime = new SessionRuntime(runtime, options);
        await sessionRuntime.#bind(sessionRuntime.#session);

        return sessionRuntime;
    }

    /** Selectable models, skills, and slash commands offered by the current session. */
    config(): SessionConfig {
        const session = this.#session;
        return toSessionConfig({
            extensionCommands: session.extensionRunner.getRegisteredCommands(),
            models: session.modelRuntime.getAvailableSnapshot(),
            promptTemplates: session.promptTemplates,
            skills: session.resourceLoader.getSkills().skills,
        });
    }

    /**
     * Release the session and its extensions. Safe to call twice.
     *
     * Subscribers hear `closed` first, so a socket can tell its client why it stops receiving
     * instead of waiting for a heartbeat that will never come.
     *
     * The SDK runtime does two things a bare `session.dispose()` does not: it emits
     * `session_shutdown` so extensions can clean up, and it waits for pending credential writes. An
     * OAuth refresh token is single use, so exiting before the new one is stored loses the login.
     */
    async dispose(): Promise<void> {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#emit({ type: "closed" });
        // An extension may still wait for a dialog; cancel it before the session goes away.
        this.#ui.reset();
        this.#listeners.clear();
        this.#unwatch();
        await this.#runtime.dispose();
    }

    /** Publish the transcript and state changes that have not reached subscribers yet. */
    flush(): void {
        this.#scheduleFlush();
    }

    /** Replace the conversation with one forked at `entryId`. */
    async fork(entryId: string, options?: ForkOptions): Promise<{ cancelled: boolean; selectedText?: string }> {
        const result = await this.#runtime.fork(entryId, options);
        this.flush();
        return result;
    }

    /** Replace the conversation with a new, empty session. */
    async newSession(options?: NewSessionOptions): Promise<{ cancelled: boolean }> {
        const result = await this.#runtime.newSession(options);
        this.flush();
        return result;
    }

    /**
     * Live state of the session, read from the SDK when asked.
     *
     * The context estimate is the expensive field: it rebuilds the session projection, which walks
     * every entry. It is cached until the entry log or the model changes, because nothing else can
     * move it.
     */
    state(): SessionState {
        const session = this.#session;
        return toSessionState({
            autoCompactionEnabled: session.autoCompactionEnabled,
            contextUsage: this.#contextUsage(),
            followUpMessages: session.getFollowUpMessages(),
            followUpMode: session.followUpMode,
            isCompacting: session.isCompacting,
            isStreaming: session.isStreaming,
            model: session.model,
            steeringMessages: session.getSteeringMessages(),
            steeringMode: session.steeringMode,
            thinkingLevel: session.thinkingLevel,
        });
    }

    /** Listen to everything this runtime reports; survives a session replacement. */
    subscribe(listener: (event: SessionRuntimeEvent) => void): () => void {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }

    /** Switch this runtime to another session file; the owner decides whether the target is free. */
    async switchSession(path: string, options?: SwitchSessionOptions): Promise<{ cancelled: boolean }> {
        const result = await this.#runtime.switchSession(path, options);
        this.flush();
        return result;
    }

    /**
     * Build the transcript a client asked for, from the current session.
     *
     * `maxInlineBytes` belongs to the transport that carries the transcript: a socket message has a
     * frame budget, while the transcript endpoint passes `Infinity` because a response body has no
     * frame limit and must never answer with another fetch instruction.
     */
    transcript(query: SessionTranscriptQuery, maxInlineBytes: number): SessionTranscript {
        const manager = this.#session.sessionManager;
        return toSessionTranscript({
            entries: manager.getEntries(),
            entriesVersion: SESSION_ENTRIES_VERSION,
            leafId: manager.getLeafId(),
            maxInlineBytes,
            query,
        });
    }

    async #bind(session: AgentSession): Promise<void> {
        await session.bindExtensions({
            commandContextActions: this.#commandActions(session),
            mode: "rpc",
            // A failing extension must reach the client, not only the log.
            onError: (error) => {
                this.#emit({
                    error: { error: error.error, event: error.event, extensionPath: error.extensionPath },
                    type: "extension-error",
                });
                this.#hooks.extensionError?.(error);
            },
            ...(this.#hooks.shutdownRequested === undefined ? {} : { shutdownHandler: this.#hooks.shutdownRequested }),
            uiContext: this.#ui.uiContext,
        });
    }

    /** Actions an extension command may request; a swap reports the new session through `replaced`. */
    #commandActions(session: AgentSession): ExtensionCommandContextActions {
        return {
            fork: async (entryId, options) => {
                const result = await this.fork(entryId, options);
                return { cancelled: result.cancelled };
            },
            navigateTree: async (targetId, options) => {
                const result = await session.navigateTree(targetId, options);
                this.flush();
                return { cancelled: result.cancelled };
            },
            newSession: async (options) => await this.newSession(options),
            reload: async () => {
                // Reload replaces the extension set, so the chrome it set no longer describes it.
                this.#ui.reset();
                await session.reload();
                this.flush();
            },
            switchSession: async (path, options) =>
                // The owner knows which session ids are open; without it a switch could open a
                // second runtime on a file another one already writes.
                this.#hooks.switchRequest === undefined
                    ? { cancelled: true }
                    : await this.#hooks.switchRequest(path, options),
            waitForIdle: () => session.waitForIdle(),
        };
    }

    /** Estimated context usage, recomputed only when the entry log or the model changed. */
    #contextUsage(): ContextUsage | undefined {
        const session = this.#session;
        const model = session.model;
        // `getEntryCount` is O(1) and always current, while the cached count moves with the flush.
        const key = `${session.sessionId}:${session.sessionManager.getEntryCount()}:${model?.provider ?? ""}/${model?.id ?? ""}`;
        if (key !== this.#usageKey) {
            this.#usage = session.getContextUsage();
            this.#usageKey = key;
        }
        return this.#usage;
    }

    #emit(event: SessionRuntimeEvent): void {
        for (const listener of this.#listeners) {
            try {
                listener(event);
            } catch (error) {
                this.#hooks.listenerError?.(error);
            }
        }
    }

    /** Broadcast the appended entries and the current state, unless neither moved. */
    #flushChanges(): void {
        const manager = this.#session.sessionManager;
        const leafId = manager.getLeafId();
        // `getEntries` copies the whole log, so read it only when the count says something was added.
        const entryCount = manager.getEntryCount();
        if (entryCount !== this.#entryCount || leafId !== this.#leafId) {
            const appended = manager.getEntries().slice(this.#entryCount);
            this.#entryCount = entryCount;
            this.#leafId = leafId;
            this.#emit({
                transcript: {
                    entries: toSessionEntries(appended, SESSION_TRANSCRIPT_INLINE_MAX_BYTES),
                    entriesVersion: SESSION_ENTRIES_VERSION,
                    leafId,
                    mode: "appended",
                },
                type: "transcript",
            });
        }

        // `setModel` announces nothing to subscribers, but it appends an entry, and the append wakes
        // this flush; the state diff is what turns that wake-up into a model change on the client.
        const state = this.state();
        const stateJson = JSON.stringify(state);
        if (stateJson !== this.#lastStateJson) {
            this.#lastStateJson = stateJson;
            this.#emit({ state, type: "state" });
        }
    }

    #scheduleFlush(): void {
        if (this.#flushScheduled || this.#disposed) {
            return;
        }
        this.#flushScheduled = true;
        queueMicrotask(() => {
            this.#flushScheduled = false;
            if (!this.#disposed) {
                this.#flushChanges();
            }
        });
    }

    #unobserveAppends: () => void = () => {};

    #unsubscribeSession: () => void = () => {};

    #unwatch(): void {
        this.#unsubscribeSession();
        this.#unsubscribeSession = () => {};
        this.#unobserveAppends();
        this.#unobserveAppends = () => {};
    }

    /** Follow one session: events for subscribers, and appends for the transcript broadcast. */
    #watch(session: AgentSession): void {
        this.#unwatch();
        this.#session = session;
        // A session that just replaced the previous one has no open reply of its own.
        this.#liveMessage = null;
        const manager = session.sessionManager;
        this.#entryCount = manager.getEntryCount();
        this.#leafId = manager.getLeafId();
        this.#lastStateJson = JSON.stringify(this.state());

        this.#unsubscribeSession = session.subscribe((event) => {
            // Only an assistant reply stays open between its start and its end; the entries of the
            // other messages reach the transcript right away. Pi copies the partial reply into
            // `message` for every stream update.
            switch (event.type) {
                case "agent_settled":
                    // A run that settles without an end would otherwise leave a reply marked as
                    // streaming.
                    this.#liveMessage = null;
                    break;
                case "message_end":
                    if (event.message.role === "assistant") {
                        this.#liveMessage = null;
                    }
                    break;
                case "message_start":
                case "message_update":
                    if (event.message.role === "assistant") {
                        this.#liveMessage = event.message;
                    }
                    break;
                default:
                    break;
            }
            // A delta cannot change the transcript or the state; every other event can.
            if (!STREAM_DELTA_EVENTS.has(event.type)) {
                this.#scheduleFlush();
            }
            this.#emit({ event, type: "agent" });
        });
        // `setModel` and `setLabel` write entries without an event; the append observer catches them,
        // and the entry count diff keeps a duplicate wake-up harmless.
        this.#unobserveAppends = observeSessionAppends(manager, () => {
            this.#scheduleFlush();
        });
    }
}
