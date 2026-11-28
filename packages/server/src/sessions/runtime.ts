import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";

import {
    type AgentSession,
    type AgentSessionEvent,
    type ContextUsage,
    type ExtensionCommandContextActions,
    type FileEntry,
    getAgentDir,
    type JsonAgentSessionEvent,
    type PromptOptions,
    SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
    assertNever,
    type CatalogDelta,
    type CatalogSnapshot,
    type CreateSessionOptions,
    parseSessionId,
    parseSessionWsServerMessage,
    parseSyncEpoch,
    SESSION_CLOSE_CODE,
    type SessionCloseCode,
    type SessionDelta,
    type SessionDetailResponse,
    type SessionHandshake,
    type SessionId,
    type SessionListResponse,
    type SessionModelInfo,
    type SessionPrefixAnchor,
    type SessionQueuedInputDisposition,
    type SessionRoutedModel,
    type SessionRpcCommand,
    type SessionRpcServerMessage,
    type SessionRuntimeState,
    type SessionSnapshot,
    type SessionStatePatch,
    type SessionStateSnapshot,
    type SessionSummary,
    type SessionWsClientMessage,
    type SessionWsCommandName,
    type SessionWsServerMessage,
    type StrictOmit,
    type SyncHandshake,
    WS_CLOSE_CODE,
} from "@pivia/protocol";
import { randomUUID } from "node:crypto";
import { realpathSync, type Stats, statSync } from "node:fs";
import { mkdir, realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import {
    type AwaitWriteFinishOptions,
    DiskWatcher,
    type ReconcileSyncControls,
    type WatchBackendFactory,
    type WatchTriggerReason,
} from "../fs/watcher.ts";
import { createLogger } from "../logger.ts";
import {
    MAX_WS_INLINE_ENTRIES_BYTES,
    ReplayRingBuffer,
    shouldOffloadPayload,
    type SyncSnapshotResult,
    SyncStreamHost,
    type SyncTransportClient,
} from "../sync/index.ts";
import {
    defaultProjectSessionDir,
    isMissingFsError,
    type SessionCatalog,
    sliceEntriesForAnchor,
    targetsFromCatalogSnapshot,
} from "./catalog.ts";
import {
    detectActiveDiskChange,
    diffCatalogSnapshots,
    diffSessionSummaryForCatalog,
    diffSessionSummaryPatch,
    mergeCatalogEntries,
    mergeSessionSummaries,
    type PendingExternalSync,
    type TrackedDiskFile,
} from "./disk-sync.ts";
import { toWireSessionEvent } from "./events.ts";
import { SessionUiBridge } from "./extension-ui.ts";
import { createPiRuntimeFactory } from "./pi-runtime.ts";

/** Maximum retries for `list()` when a concurrent session close changes `closeVersion` mid-scan. */
const MAX_LIST_RETRIES = 2;

/** How long an open runtime without clients is kept before it is reclaimed. */
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

/** Default grace period for a `session_shutdown` dialog while clients are still attached. */
const DEFAULT_SHUTDOWN_UI_TIMEOUT_MS = 5_000;

/** Default coalesce interval (ms) for streaming `text_delta` / `thinking_delta` frames. */
const DEFAULT_STREAM_COALESCE_MS = 16;

/** Open runtime handle returned by {@link SessionRegistry.open} and `createSession`. */
export interface ActiveSessionHandle {
    readonly cwd: string;
    /** Managed session for host extensions and tests. */
    readonly session: ManagedSession;
    readonly sessionId: SessionId;
    /** Current summary, including live state and attached client count. */
    summarize(): SessionSummary;
}

/** Options for {@link SessionRegistry.closeSession}. */
export interface CloseSessionOptions {
    /** Close code sent to every attached client. Defaults to `sessionClosed`. */
    readonly closeCode?: SessionCloseCode;
    /** Human-readable close reason sent to every attached client. Defaults to "Session closed". */
    readonly closeReason?: string;
    /** Dispose dialogs and close clients immediately instead of waiting for the shutdown grace period. */
    readonly force?: boolean;
}

export type { CreateSessionOptions };

/** Configuration for automatic disk change watching and reconciliation in {@link SessionRegistry}. */
export interface DiskSyncOptions {
    /** Wait for chunked writes to stabilize before triggering reconcile; defaults to `false`. */
    readonly awaitWriteFinish?: AwaitWriteFinishOptions | boolean | undefined;
    /** Injectable {@link WatchBackendFactory} for deterministic testing; defaults to `chokidar`. */
    readonly backendFactory?: undefined | WatchBackendFactory;
    /** Debounce window in milliseconds for coalescing filesystem event bursts; defaults to 100 ms. */
    readonly debounceMs?: number | undefined;
    /** Enable automatic disk watching and polling; defaults to `true`. */
    readonly enabled?: boolean | undefined;
    /** Maximum simultaneous watched paths; defaults to 256. */
    readonly maxWatchers?: number | undefined;
    /** Fallback polling interval in milliseconds (`0` disables polling); defaults to 5000 ms. */
    readonly pollIntervalMs?: number | undefined;
    /** Force stat-based polling in the underlying watcher; defaults to `false`. */
    readonly usePolling?: boolean | undefined;
}

/** Extension bindings the registry installs on every managed session. */
export type ManagedExtensionBindings = Readonly<
    Required<Pick<SdkExtensionBindings, "commandContextActions" | "onError" | "shutdownHandler" | "uiContext">>
>;

/** Options for one managed prompt, derived from the SDK {@link PromptOptions}. */
export type ManagedPromptOptions = Readonly<
    Pick<PromptOptions, "images" | "streamingBehavior"> & Required<Pick<PromptOptions, "preflightResult">>
>;

/** One runtime and its session. `dispose()` must emit `session_shutdown` before releasing resources. */
export interface ManagedRuntime {
    dispose(): Promise<void>;
    readonly session: ManagedSession;
}

/**
 * Minimal session surface owned by the registry.
 *
 * `getEntries()` includes the session header as its first entry so summaries and detail responses
 * can be built from memory, including new sessions that have not flushed a file yet.
 */
export interface ManagedSession {
    abort: AgentSession["abort"];
    bindExtensions(bindings: ManagedExtensionBindings): Promise<void>;
    clearQueue: AgentSession["clearQueue"];
    compact: AgentSession["compact"];
    followUp(text: string, images?: ImageContent[]): Promise<SessionQueuedInputDisposition>;
    getAvailableModels(): readonly SessionModelInfo[];
    getAvailableThinkingLevels(): readonly ThinkingLevel[];
    getCwd(): string;
    getEntries(): readonly FileEntry[];
    /** Total entries including the session header, computed in O(1) when supported. */
    getEntryCount(): number;
    getName(): null | string;
    getState(): ManagedSessionState;
    /** Subscribe to synchronous `SessionManager` entry appends for microtask catch-up broadcasts. */
    onEntryAppended?(listener: () => void): () => void;
    prompt(text: string, options: ManagedPromptOptions): Promise<void>;
    reload(): Promise<void>;
    readonly sessionId: SessionId;
    /** Returns the selected model, or throws when the model is unknown or has no credentials. */
    setModel(provider: string, modelId: string): Promise<SessionModelInfo>;
    setSessionName: AgentSession["setSessionName"];
    setThinkingLevel(level: ThinkingLevel): void;
    steer(text: string, images?: ImageContent[]): Promise<SessionQueuedInputDisposition>;
    subscribe: AgentSession["subscribe"];
    waitForIdle: AgentSession["waitForIdle"];
}

/** State exposed by a managed session runtime. */
export type ManagedSessionState = StrictOmit<SessionStateSnapshot, "cwd" | "name" | "sessionId">;

/** Creates one managed runtime for an opened or newly created session. */
export type RuntimeFactory = (input: RuntimeFactoryInput) => Promise<ManagedRuntime>;

/** Input for {@link RuntimeFactory}. */
export interface RuntimeFactoryInput {
    readonly agentDir: string;
    readonly cwd: string;
    /** Session directory for a custom layout, or the per-project directory of the default layout. */
    readonly sessionDir: string | undefined;
    readonly sessionManager: SessionManager;
}

/** One attached client's RPC command channel. */
export interface SessionAttachment {
    detach(): void;
    handleMessage(message: SessionWsClientMessage): Promise<void>;
    readonly sessionId: SessionId;
}

/** Options for {@link SessionRegistry.attach}. */
export type SessionAttachOptions = SessionHandshake;

/** Transport that receives one session's server messages. */
export interface SessionClient {
    /** Close the transport because the session runtime went away. */
    close?(code: SessionCloseCode, reason: string): void;
    /** Deliver one message. A backlogged transport must close itself; the close handler detaches it. */
    send(message: SessionWsServerMessage): void;
    /** Optional pre-serialized send path to avoid double `JSON.stringify` after size measurement. */
    sendRaw?(raw: string): void;
}

/** Error codes that HTTP and WebSocket routes map to client-visible responses. */
export type SessionRegistryErrorCode = "directory_not_found" | "invalid_request" | "not_found";

/** Structured logger contract used by {@link SessionRegistry}. */
export interface SessionRegistryLogger {
    warn(record: Record<string, unknown>, message: string): void;
}

/** Options for {@link SessionRegistryOptions}. */
export interface SessionRegistryOptions {
    /** Agent configuration directory; defaults to `getAgentDir()`. */
    readonly agentDir?: string | undefined;
    /** Catalog used to discover and open sessions from disk. */
    readonly catalog: SessionCatalog;
    /** Configuration for watching external disk updates; defaults to enabled. */
    readonly diskSync?: DiskSyncOptions | undefined;
    /** Idle reclamation timeout in milliseconds; `0` disables reclamation. Defaults to 15 minutes. */
    readonly idleTimeoutMs?: number | undefined;
    readonly logger?: SessionRegistryLogger | undefined;
    /** Clock used for summary and pending-dialog timestamps; defaults to `Date.now`. */
    readonly nowMs?: (() => number) | undefined;
    /**
     * How long a pending UI dialog may keep an open session alive without clients.
     * `null` (default) waits indefinitely for a reconnecting user; a number is a fallback timeout.
     */
    readonly pendingUiTimeoutMs?: null | number | undefined;
    /** Runtime factory; defaults to the in-process pi `AgentSessionRuntime` factory. */
    readonly runtimeFactory?: RuntimeFactory | undefined;
    /**
     * Grace period for `session_shutdown` dialogs while a client is still attached.
     * `0` disposes the bridge immediately. Defaults to 5 seconds.
     */
    readonly shutdownUiTimeoutMs?: number | undefined;
    /**
     * Coalesce window (ms) for consecutive `text_delta` / `thinking_delta` events on the same content
     * block before broadcasting over WebSocket. `0` disables coalescing. Defaults to 16 ms.
     */
    readonly streamCoalesceMs?: number | undefined;
}

interface ActiveSession {
    readonly clients: Set<SessionClient>;
    readonly createdAtMs: number;
    readonly cwd: string;
    diskFile: TrackedDiskFile;
    diskSizeBytes: number | undefined;
    firstMessage: null | string;
    flushScheduled: boolean;
    readonly hasParent: boolean;
    idleTimer: NodeJS.Timeout | undefined;
    lastActivityMs: number;
    lastBroadcastEntryCount: number;
    lastClientDetachMs: number | undefined;
    lastSummary: null | SessionSummary;
    lastTrackedState: {
        -readonly [
            K in
                | "autoCompactionEnabled"
                | "contextUsage"
                | "followUpMode"
                | "messageCount"
                | "routedModel"
                | "steeringMode"
        ]: SessionStateSnapshot[K];
    };
    lifecycle: ActiveSessionLifecycle;
    liveMessage: AssistantMessage | null;
    localWriteSeq: number;
    pendingExternalSync: PendingExternalSync;
    pendingStreamDelta: PendingStreamDelta;
    readonly readyPromise: Promise<void>;
    readonly runtime: ManagedRuntime;
    readonly sessionId: SessionId;
    readonly syncHost: SyncStreamHost<"session", SessionSnapshot, SessionDelta, SessionPrefixAnchor, SessionCloseCode>;
    readonly uiBridge: SessionUiBridge;
    unsubscribe: () => void;
    unsubscribeEntries: () => void;
}

type ActiveSessionLifecycle =
    | { readonly closePromise: Promise<void>; readonly phase: "closing" }
    | { readonly phase: "open" }
    | { readonly phase: "starting" };

/** Delta subtypes eligible for per-frame stream coalescing without altering message structure. */
type CoalescedDeltaKind = "text_delta" | "thinking_delta";

/** Pending stream delta buffer for one active session, preserving exact wire ordering across non-delta boundaries. */
type PendingStreamDelta =
    | {
          readonly contentIndex: number;
          readonly delta: string;
          readonly deltaType: CoalescedDeltaKind;
          readonly kind: "buffered";
          readonly timer: ReturnType<typeof setTimeout>;
          readonly usage: AssistantMessage["usage"];
      }
    | { readonly kind: "idle" };

type SdkExtensionBindings = Parameters<AgentSession["bindExtensions"]>[0];

/**
 * Owns every open `AgentSessionRuntime` on this host.
 *
 * Opening the same session concurrently shares one in-flight promise, so two clients can never
 * create two runtimes for one session file. Sessions without clients are reclaimed after the idle
 * timeout; pending dialogs pause reclamation unless `pendingUiTimeoutMs` sets a fallback.
 * `disposeAll()` force-releases everything when the server closes.
 */
export class SessionRegistry {
    /** Number of active runtimes, including sessions that are still starting or closing. */
    get activeSessionCount(): number {
        return this.active.size;
    }
    private readonly active = new Map<SessionId, ActiveSession>();
    private readonly agentDir: string;
    private readonly catalog: SessionCatalog;
    private readonly catalogBuffer: ReplayRingBuffer<"catalog", CatalogDelta>;
    private readonly catalogHost: SyncStreamHost<"catalog", CatalogSnapshot, CatalogDelta>;
    private catalogSeeded = false;
    private closeVersion = 0;
    private readonly diskWatcher: DiskWatcher | undefined;
    private disposed = false;
    private readonly idleTimeoutMs: number;
    private readonly logger: SessionRegistryLogger;
    private readonly nowMs: () => number;
    private readonly opening = new Map<SessionId, Promise<ActiveSessionHandle>>();
    private readonly pendingRegistrations = new Set<Promise<unknown>>();
    private readonly pendingUiTimeoutMs: null | number;
    private readonly publishedCatalog = new Map<SessionId, SessionSummary>();
    private reconcileChain: Promise<void> = Promise.resolve();
    private readonly runtimeFactory: RuntimeFactory;
    private readonly shutdownUiTimeoutMs: number;

    private readonly streamCoalesceMs: number;

    constructor(options: SessionRegistryOptions) {
        this.catalog = options.catalog;
        this.agentDir = options.agentDir ?? getAgentDir();
        this.logger = options.logger ?? createLogger();
        this.nowMs = options.nowMs ?? (() => Date.now());
        const catalogEpoch = parseSyncEpoch<"catalog">(randomUUID());
        if (catalogEpoch === null) {
            throw new Error("Generated invalid catalog epoch.");
        }
        this.catalogBuffer = new ReplayRingBuffer<"catalog", CatalogDelta>({ epoch: catalogEpoch });
        this.catalogHost = new SyncStreamHost<"catalog", CatalogSnapshot, CatalogDelta>({
            buffer: this.catalogBuffer,
            getSnapshot: () => this.getCatalogSnapshot(),
            logger: this.logger,
        });

        const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
        if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs < 0) {
            throw new Error("idleTimeoutMs must be a non-negative finite number.");
        }
        this.idleTimeoutMs = idleTimeoutMs;

        const shutdownUiTimeoutMs = options.shutdownUiTimeoutMs ?? DEFAULT_SHUTDOWN_UI_TIMEOUT_MS;
        if (!Number.isFinite(shutdownUiTimeoutMs) || shutdownUiTimeoutMs < 0) {
            throw new Error("shutdownUiTimeoutMs must be a non-negative finite number.");
        }
        this.shutdownUiTimeoutMs = shutdownUiTimeoutMs;

        const pendingUiTimeoutMs = options.pendingUiTimeoutMs ?? null;
        if (pendingUiTimeoutMs !== null && (!Number.isFinite(pendingUiTimeoutMs) || pendingUiTimeoutMs < 0)) {
            throw new Error("pendingUiTimeoutMs must be null or a non-negative finite number.");
        }
        this.pendingUiTimeoutMs = pendingUiTimeoutMs;

        const streamCoalesceMs = options.streamCoalesceMs ?? DEFAULT_STREAM_COALESCE_MS;
        if (!Number.isFinite(streamCoalesceMs) || streamCoalesceMs < 0) {
            throw new Error("streamCoalesceMs must be a non-negative finite number.");
        }
        this.streamCoalesceMs = streamCoalesceMs;

        this.runtimeFactory =
            options.runtimeFactory ??
            createPiRuntimeFactory({
                agentDir: this.agentDir,
                logger: this.logger,
            });

        if (options.diskSync?.enabled !== false) {
            this.diskWatcher = new DiskWatcher({
                awaitWriteFinish: options.diskSync?.awaitWriteFinish,
                backendFactory: options.diskSync?.backendFactory,
                debounceMs: options.diskSync?.debounceMs,
                logger: this.logger,
                maxWatchers: options.diskSync?.maxWatchers,
                onReconcile: (reasons, syncControls) => this.enqueueReconcile(reasons, syncControls),
                pollIntervalMs: options.diskSync?.pollIntervalMs,
                resolveTargets: () => this.catalog.resolveWatchTargets(),
                usePolling: options.diskSync?.usePolling,
            });
            this.diskWatcher.start();
        }
    }

    /**
     * Register one transport for a session and send its initial Tier 1 replay or Tier 2/3 snapshot.
     *
     * Attach is allowed while the session is `starting` so startup dialogs can reach a client.
     * It is rejected in `closing`.
     *
     * @throws SessionRegistryError with code `"not_found"` when the runtime is not open.
     */
    attach(sessionId: SessionId, client: SessionClient, options: SessionAttachOptions = {}): SessionAttachment {
        const entry = this.active.get(sessionId);
        if (entry === undefined) {
            throw new SessionRegistryError("not_found", "Session is not open.");
        }
        if (entry.lifecycle.phase === "closing") {
            throw new SessionRegistryError("not_found", "Session is closing.");
        }

        const transport: SyncTransportClient<SessionCloseCode> = {
            close: (code, reason) => {
                client.close?.(code, reason);
            },
            sendRaw: (raw) => {
                if (client.sendRaw !== undefined) {
                    client.sendRaw(raw);
                } else {
                    const parsed = parseSessionWsServerMessage(JSON.parse(raw) as unknown);
                    if (parsed !== null) {
                        client.send(parsed);
                    }
                }
            },
        };

        // Flush any buffered stream delta before registering the new client so Tier 1 replay and
        // initial snapshots both include every already-emitted token cleanly in the replay buffer.
        this.flushEntryStreamDelta(entry);
        entry.clients.add(client);
        this.clearIdleTimer(entry);
        const detachSync = entry.syncHost.attach(transport, options);
        this.emitSessionUpdated(entry);

        let attached = true;
        return {
            detach: () => {
                if (!attached) {
                    return;
                }
                attached = false;
                detachSync();
                entry.clients.delete(client);
                this.emitSessionUpdated(entry);
                if (entry.clients.size > 0) {
                    return;
                }
                entry.lastClientDetachMs = this.nowMs();
                if (entry.lifecycle.phase === "closing") {
                    // A closing session no longer has anyone who can answer a shutdown dialog.
                    entry.uiBridge.dispose();
                } else if (entry.lifecycle.phase === "open") {
                    this.touch(entry);
                }
            },
            handleMessage: async (message) => {
                await this.handleMessage(entry, client, message);
            },
            sessionId,
        };
    }

    /** Attach a WebSocket client transport to the workspace catalog stream. */
    attachCatalog(client: SyncTransportClient, handshake: SyncHandshake<"catalog"> = {}): () => void {
        return this.catalogHost.attach(client, handshake);
    }

    /**
     * Dispose one open runtime and close its clients.
     *
     * While clients are attached, a `session_shutdown` dialog gets `shutdownUiTimeoutMs` to be
     * answered. Forced closes and sessions without clients dispose the bridge immediately.
     * Concurrent calls share one close operation. Returns false when the session is not open.
     */
    async closeSession(id: SessionId, options: CloseSessionOptions = {}): Promise<boolean> {
        const entry = this.active.get(id);
        if (entry === undefined) {
            return false;
        }
        const closeCode = options.closeCode ?? SESSION_CLOSE_CODE.sessionClosed;
        const closeReason = options.closeReason ?? "Session closed";

        if (entry.lifecycle.phase === "closing") {
            if (options.force === true) {
                entry.uiBridge.dispose();
                entry.syncHost.dispose(closeCode, closeReason);
                entry.clients.clear();
            }
            await entry.lifecycle.closePromise;
            return true;
        }

        const wasStarting = entry.lifecycle.phase === "starting";
        const closing = Promise.withResolvers<void>();
        entry.lifecycle = { closePromise: closing.promise, phase: "closing" };
        this.emitSessionUpdated(entry);
        void this.closeSessionInternal(entry, wasStarting, options.force === true, closeCode, closeReason).then(
            closing.resolve,
            closing.reject,
        );
        await closing.promise;
        return true;
    }

    /**
     * Create and register a new session runtime for `cwd`.
     *
     * Returns while extensions are still binding; commands wait for `readyPromise` and the
     * `starting` phase lets a client attach and answer `session_start` dialogs.
     *
     * @throws SessionRegistryError with code `"invalid_request"` when `cwd` is not an existing
     * directory with an absolute path.
     */
    async createSession(cwd: string, options: CreateSessionOptions = {}): Promise<ActiveSessionHandle> {
        this.assertUsable();
        const registration = this.createSessionInternal(cwd, options.createDirectory === true);
        this.pendingRegistrations.add(registration);
        try {
            return await registration;
        } finally {
            this.pendingRegistrations.delete(registration);
        }
    }

    /** Dispose every in-flight registration and every active runtime. Safe to call more than once. */
    async disposeAll(): Promise<void> {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        await this.diskWatcher?.dispose();
        await this.reconcileChain.catch(() => {});
        this.catalogHost.dispose(WS_CLOSE_CODE.goingAway, "Server going away");

        // Force-close current entries first so an open() waiting on closePromise cannot keep
        // disposeAll blocked behind a shutdown dialog.
        const firstCloses = this.forceCloseAll();
        await Promise.allSettled([...this.opening.values(), ...this.pendingRegistrations]);
        const remainingCloses = this.forceCloseAll();
        await Promise.all([...firstCloses, ...remainingCloses]);
    }

    /** Prefer live runtime entries over the disk copy so an unflushed new session is readable. */
    async getById(id: SessionId, sliceAnchor?: SessionPrefixAnchor): Promise<null | SessionDetailResponse> {
        const entry = this.active.get(id);
        if (entry !== undefined) {
            const entries = entry.runtime.session.getEntries();
            const sliced = sliceAnchor
                ? sliceEntriesForAnchor(id, entries, this.catalog.entriesVersion, sliceAnchor)
                : { baseEntryCount: 0, entries, prefixMatched: false };
            return {
                baseEntryCount: sliced.baseEntryCount,
                entries: sliced.entries,
                entriesVersion: this.catalog.entriesVersion,
                session: this.summarizeEntry(entry),
            };
        }
        return this.catalog.getById(id, sliceAnchor);
    }

    /** Merge disk discovery with live runtimes, including new sessions that have not flushed a file. */
    async list(): Promise<SessionListResponse> {
        const { cursor, snapshot } = await this.getCatalogSnapshot();
        return {
            ...snapshot,
            cursor,
        };
    }

    /**
     * Open one session from disk or return the already open runtime.
     *
     * A session that is still `starting` is returned immediately; its commands wait for
     * `bindExtensions`. A session in `closing` is awaited, then reopened from disk so two
     * runtimes never share one session file.
     *
     * @throws SessionRegistryError with code `"not_found"` when the session is unknown or its file
     * fails the catalog containment checks.
     */
    async open(id: SessionId): Promise<ActiveSessionHandle> {
        this.assertUsable();
        const registration = this.openHandle(id);
        this.pendingRegistrations.add(registration);
        try {
            return await registration;
        } finally {
            this.pendingRegistrations.delete(registration);
        }
    }

    /** Enqueue and await one serialized disk reconciliation pass against the catalog and open runtimes. */
    async reconcileDisk(): Promise<void> {
        if (this.disposed) {
            return;
        }
        await this.enqueueReconcile(new Set<WatchTriggerReason>(["manual"]));
    }

    private assertUsable(): void {
        if (this.disposed) {
            throw new Error("Session registry is disposed.");
        }
    }

    private async bindRuntime(entry: ActiveSession, ready: PromiseWithResolvers<void>): Promise<void> {
        let shutdownRequested = false;
        // `shutdownHandler` can run during `bindExtensions`, so the flag is read after binding.
        const closeAfterStartupShutdown = (requested: boolean): void => {
            if (!requested) {
                return;
            }
            void this.closeSession(entry.sessionId).catch((error: unknown) => {
                this.logger.warn(
                    { err: error, sessionId: entry.sessionId },
                    "failed to close session after startup shutdown request",
                );
            });
        };
        try {
            await entry.runtime.session.bindExtensions({
                commandContextActions: this.createCommandContextActions(entry),
                onError: (error) => {
                    this.logger.warn(
                        {
                            err: error,
                            event: error.event,
                            extensionPath: error.extensionPath,
                            sessionId: entry.sessionId,
                        },
                        "extension handler failed",
                    );
                    this.publishSessionDelta(entry.sessionId, {
                        error: error.error,
                        event: error.event,
                        extensionPath: error.extensionPath,
                        kind: "extension_error",
                    });
                },
                shutdownHandler: () => {
                    // An extension shutdown request closes this session only; the server keeps serving.
                    shutdownRequested = true;
                    if (this.active.get(entry.sessionId) === entry && entry.lifecycle.phase === "open") {
                        void this.closeSession(entry.sessionId).catch((error: unknown) => {
                            this.logger.warn(
                                { err: error, sessionId: entry.sessionId },
                                "failed to close session after shutdown request",
                            );
                        });
                    }
                },
                uiContext: entry.uiBridge.context,
            });
        } catch (error) {
            await this.failRuntime(entry, error);
            ready.reject(error);
            return;
        }

        if (entry.lifecycle.phase === "starting") {
            entry.lifecycle = { phase: "open" };
            ready.resolve();
            this.touch(entry);
            this.emitSessionUpdated(entry);
            this.flushPendingExternalSync(entry);
            closeAfterStartupShutdown(shutdownRequested);
            return;
        }

        // closeSession() set the phase to closing while binding; let it continue.
        ready.resolve();
    }

    private buildSessionSnapshot(
        sessionId: SessionId,
        hint: SessionPrefixAnchor | undefined,
    ): SyncSnapshotResult<"session", SessionSnapshot> {
        const entry = this.active.get(sessionId);
        if (entry === undefined) {
            throw new SessionRegistryError("not_found", "Session is not open.");
        }
        // Flush any buffered stream delta before capturing `cursor` so an incoming snapshot never
        // pairs post-delta `liveMessage` text with a pre-delta cursor.
        this.flushEntryStreamDelta(entry);
        const entriesVersion = this.catalog.entriesVersion;
        const entries = entry.runtime.session.getEntries();
        const totalCount = entries.length;
        const state = this.buildState(entry);
        const pendingUiRequests = entry.uiBridge.pendingRequests();
        const cursor = entry.syncHost.buffer.currentCursor;

        const sliced =
            hint !== undefined
                ? sliceEntriesForAnchor(entry.sessionId, entries, entriesVersion, hint)
                : { baseEntryCount: 0, entries, prefixMatched: false };

        const overDiskHint =
            sliced.baseEntryCount === 0 &&
            entry.diskSizeBytes !== undefined &&
            entry.diskSizeBytes > MAX_WS_INLINE_ENTRIES_BYTES;
        if (shouldOffloadPayload({ itemCount: sliced.entries.length }) || overDiskHint) {
            return {
                cursor,
                snapshot: {
                    baseEntryCount: sliced.baseEntryCount,
                    entries: { meta: { entryCount: totalCount }, mode: "http" },
                    entriesVersion,
                    liveMessage: entry.liveMessage,
                    pendingUiRequests,
                    state,
                    uiState: entry.uiBridge.uiState(),
                },
            };
        }

        const inlineSnapshot: SessionSnapshot = {
            baseEntryCount: sliced.baseEntryCount,
            entries: { data: sliced.entries, mode: "inline" },
            entriesVersion,
            liveMessage: entry.liveMessage,
            pendingUiRequests,
            state,
            uiState: entry.uiBridge.uiState(),
        };
        const serializedBytes = Buffer.byteLength(JSON.stringify(inlineSnapshot), "utf8");
        if (shouldOffloadPayload({ serializedBytes })) {
            return {
                cursor,
                snapshot: {
                    baseEntryCount: sliced.baseEntryCount,
                    entries: { meta: { entryCount: totalCount }, mode: "http" },
                    entriesVersion,
                    liveMessage: entry.liveMessage,
                    pendingUiRequests,
                    state,
                    uiState: entry.uiBridge.uiState(),
                },
            };
        }
        return { cursor, snapshot: inlineSnapshot };
    }

    private buildState(entry: ActiveSession): SessionStateSnapshot {
        return {
            cwd: entry.cwd,
            name: entry.runtime.session.getName(),
            sessionId: entry.sessionId,
            ...entry.runtime.session.getState(),
        };
    }

    private clearIdleTimer(entry: ActiveSession): void {
        if (entry.idleTimer === undefined) {
            return;
        }
        clearTimeout(entry.idleTimer);
        entry.idleTimer = undefined;
    }

    private clearPendingStreamDelta(entry: ActiveSession): void {
        if (entry.pendingStreamDelta.kind === "buffered") {
            clearTimeout(entry.pendingStreamDelta.timer);
            entry.pendingStreamDelta = { kind: "idle" };
        }
    }

    private async closeSessionInternal(
        entry: ActiveSession,
        wasStarting: boolean,
        force: boolean,
        closeCode: SessionCloseCode,
        closeReason: string,
    ): Promise<void> {
        this.clearIdleTimer(entry);

        if (wasStarting) {
            // Unblock a session_start dialog so bindExtensions can finish. A forced close or a
            // session without clients can settle dialogs without notifying anyone.
            if (force || entry.clients.size === 0 || this.shutdownUiTimeoutMs <= 0) {
                entry.uiBridge.dispose();
            } else {
                entry.uiBridge.cancelPending();
            }
            await entry.readyPromise.catch(() => {});
            if (this.active.get(entry.sessionId) !== entry) {
                // The bind failure path already disposed and removed the runtime.
                return;
            }
        }

        const immediate = force || entry.clients.size === 0 || this.shutdownUiTimeoutMs <= 0;
        let graceTimer: NodeJS.Timeout | undefined;

        try {
            if (immediate) {
                entry.uiBridge.dispose();
                entry.syncHost.dispose(closeCode, closeReason);
                entry.clients.clear();
            } else {
                // Keep clients and the bridge alive so session_shutdown can still ask the user.
                // The timeout and a last-client detach both dispose the bridge to unblock dispose().
                graceTimer = setTimeout(() => {
                    entry.uiBridge.dispose();
                }, this.shutdownUiTimeoutMs);
                graceTimer.unref();
            }

            try {
                await entry.runtime.dispose();
            } catch (error) {
                this.logger.warn({ err: error, sessionId: entry.sessionId }, "failed to dispose session runtime");
            }
        } finally {
            if (graceTimer !== undefined) {
                clearTimeout(graceTimer);
            }
            await this.finalizeClosedEntry(entry, closeCode, closeReason);
        }
    }

    private createCommandContextActions(entry: ActiveSession): ExtensionCommandContextActions {
        const unsupported = () => Promise.resolve({ cancelled: true });
        return {
            fork: unsupported,
            navigateTree: unsupported,
            newSession: unsupported,
            reload: async () => {
                // Extension reloads rebind the extension set; statuses and widgets from the old set
                // must not linger, and clients receive the removals as ui_request deltas.
                entry.uiBridge.resetUiState();
                await entry.runtime.session.reload();
                this.emitTrackedStateDiff(entry);
            },
            switchSession: unsupported,
            waitForIdle: () => entry.runtime.session.waitForIdle(),
        };
    }

    private createHandle(entry: ActiveSession): ActiveSessionHandle {
        return {
            cwd: entry.cwd,
            session: entry.runtime.session,
            sessionId: entry.sessionId,
            summarize: () => this.summarizeEntry(entry),
        };
    }

    private async createSessionInternal(cwd: string, createDirectory: boolean): Promise<ActiveSessionHandle> {
        const realCwd = await resolveSessionCwd(cwd, createDirectory, this.logger);
        const root = this.catalog.resolveRoot();
        const sessionDir = root.isCustom ? root.dir : defaultProjectSessionDir(root.dir, realCwd);
        const sessionManager = SessionManager.create(realCwd, sessionDir);
        const runtime = await this.runtimeFactory({
            agentDir: this.agentDir,
            cwd: realCwd,
            sessionDir,
            sessionManager,
        });
        const rawSessionId = sessionManager.getSessionId();
        const sessionId = parseSessionId(rawSessionId);
        if (sessionId === null) {
            await runtime.dispose().catch((error: unknown) => {
                this.logger.warn({ err: error, sessionId: rawSessionId }, "failed to dispose runtime with invalid id");
            });
            throw new Error(`Invalid SDK session id: ${rawSessionId}`);
        }
        const sessionFile = sessionManager.getSessionFile();
        const initialDiskFile: TrackedDiskFile =
            sessionFile === undefined ? { kind: "ephemeral" } : { expectedPath: sessionFile, kind: "unflushed" };
        return this.registerRuntime(sessionId, runtime, undefined, initialDiskFile);
    }

    private emitSessionUpdated(entry: ActiveSession): void {
        if (this.active.get(entry.sessionId) !== entry) {
            return;
        }
        const previous = entry.lastSummary;
        const next = this.summarizeEntry(entry);
        entry.lastSummary = next;
        this.publishedCatalog.set(entry.sessionId, next);
        if (previous === null) {
            return;
        }
        const patch = diffSessionSummaryPatch(previous, next);
        if (patch === null) {
            return;
        }
        this.catalogHost.publish({
            id: entry.sessionId,
            op: "patch",
            patch,
        });
    }

    private emitSessionUpserted(entry: ActiveSession, session: SessionSummary): void {
        if (this.active.get(entry.sessionId) !== entry) {
            return;
        }
        this.publishedCatalog.set(entry.sessionId, session);
        this.catalogHost.publish({
            item: session,
            op: "upsert",
        });
    }

    private emitTrackedStateDiff(entry: ActiveSession, extraPatch?: Pick<SessionStatePatch, "model">): void {
        const state = entry.runtime.session.getState();
        const prev = entry.lastTrackedState;
        const patch: {
            autoCompactionEnabled?: boolean;
            contextUsage?: SessionStateSnapshot["contextUsage"];
            followUpMode?: SessionStateSnapshot["followUpMode"];
            messageCount?: number;
            model?: SessionStatePatch["model"];
            routedModel?: SessionStateSnapshot["routedModel"];
            steeringMode?: SessionStateSnapshot["steeringMode"];
        } = extraPatch === undefined ? {} : { ...extraPatch };
        let changed = extraPatch !== undefined;
        if (!contextUsageEquals(state.contextUsage, prev.contextUsage)) {
            patch.contextUsage = state.contextUsage;
            prev.contextUsage = state.contextUsage;
            changed = true;
        }
        if (!routedModelEquals(state.routedModel, prev.routedModel)) {
            patch.routedModel = state.routedModel;
            prev.routedModel = state.routedModel;
            changed = true;
        }
        if (state.messageCount !== prev.messageCount) {
            patch.messageCount = state.messageCount;
            prev.messageCount = state.messageCount;
            changed = true;
        }
        if (state.steeringMode !== prev.steeringMode) {
            patch.steeringMode = state.steeringMode;
            prev.steeringMode = state.steeringMode;
            changed = true;
        }
        if (state.followUpMode !== prev.followUpMode) {
            patch.followUpMode = state.followUpMode;
            prev.followUpMode = state.followUpMode;
            changed = true;
        }
        if (state.autoCompactionEnabled !== prev.autoCompactionEnabled) {
            patch.autoCompactionEnabled = state.autoCompactionEnabled;
            prev.autoCompactionEnabled = state.autoCompactionEnabled;
            changed = true;
        }
        if (changed) {
            entry.syncHost.publish({ kind: "state_patched", patch });
        }
    }

    private enqueueReconcile(
        reasons: ReadonlySet<WatchTriggerReason>,
        syncControls?: ReconcileSyncControls,
    ): Promise<void> {
        const next = this.reconcileChain.then(
            () => this.runReconcilePass(reasons, syncControls),
            () => this.runReconcilePass(reasons, syncControls),
        );
        this.reconcileChain = next;
        return next;
    }

    private async failRuntime(entry: ActiveSession, error: unknown): Promise<void> {
        this.logger.warn({ err: error, sessionId: entry.sessionId }, "failed to bind session extensions");
        const closing = Promise.withResolvers<void>();
        entry.lifecycle = { closePromise: closing.promise, phase: "closing" };
        this.clearIdleTimer(entry);
        const hadDiskFile = entry.diskSizeBytes !== undefined;
        try {
            await entry.runtime.dispose();
        } catch (disposeError) {
            this.logger.warn(
                { err: disposeError, sessionId: entry.sessionId },
                "failed to dispose runtime after bind failure",
            );
        } finally {
            await this.finalizeClosedEntry(
                entry,
                SESSION_CLOSE_CODE.internalError,
                "Session failed to initialize",
                hadDiskFile,
            );
            closing.resolve();
        }
    }

    private async finalizeClosedEntry(
        entry: ActiveSession,
        closeCode: SessionCloseCode,
        closeReason: string,
        hadDiskFile = entry.diskSizeBytes !== undefined,
    ): Promise<void> {
        this.runSafeTeardownStep(entry.sessionId, "failed to dispose ui bridge on close", () => {
            entry.uiBridge.dispose();
        });
        this.runSafeTeardownStep(entry.sessionId, "failed to unsubscribe session events on close", () => {
            entry.unsubscribe();
        });
        this.runSafeTeardownStep(entry.sessionId, "failed to unsubscribe entry appends on close", () => {
            entry.unsubscribeEntries();
        });
        this.runSafeTeardownStep(entry.sessionId, "failed to clear pending stream delta on close", () => {
            this.clearPendingStreamDelta(entry);
        });
        this.runSafeTeardownStep(entry.sessionId, "failed to dispose session sync host on close", () => {
            entry.syncHost.dispose(closeCode, closeReason);
        });
        entry.clients.clear();
        // Keep the closing entry in `this.active` while checking disk persistence so concurrent
        // open() calls continue waiting on `closePromise`, then delete and publish atomically.
        const closedDisk = await this.resolvePersistedOnClose(entry.sessionId, hadDiskFile);
        if (this.active.get(entry.sessionId) === entry) {
            this.active.delete(entry.sessionId);
            this.closeVersion += 1;
            this.runSafeTeardownStep(entry.sessionId, "failed to publish session close catalog delta", () => {
                this.publishSessionClosed(entry.sessionId, closedDisk.persisted, closedDisk.summary);
            });
        }
    }

    private flushEntryStreamDelta(entry: ActiveSession): void {
        entry.pendingStreamDelta = flushPendingStreamDelta(entry.pendingStreamDelta, entry.syncHost);
    }

    private flushPendingExternalSync(entry: ActiveSession): void {
        if (
            this.disposed ||
            entry.pendingExternalSync !== "reload_when_idle" ||
            this.active.get(entry.sessionId) !== entry ||
            this.isEntryBusy(entry)
        ) {
            return;
        }
        entry.pendingExternalSync = "none";
        void this.closeSession(entry.sessionId, {
            closeCode: WS_CLOSE_CODE.goingAway,
            closeReason: "Session updated on disk",
            force: entry.clients.size === 0,
        }).catch((error: unknown) => {
            this.logger.warn(
                { err: error, sessionId: entry.sessionId },
                "failed to reload session after deferred external disk update",
            );
        });
    }

    private forceCloseAll(): Array<Promise<void>> {
        return [...this.active.keys()].map((id) =>
            this.closeSession(id, {
                closeCode: SESSION_CLOSE_CODE.goingAway,
                closeReason: "Server going away",
                force: true,
            }).then(
                () => {},
                (error: unknown) => {
                    this.logger.warn({ err: error, sessionId: id }, "failed to close session during shutdown");
                },
            ),
        );
    }

    private async getCatalogSnapshot(): Promise<SyncSnapshotResult<"catalog", CatalogSnapshot>> {
        for (let attempt = 0; attempt <= MAX_LIST_RETRIES; attempt += 1) {
            const versionBefore = this.closeVersion;
            const disk = await this.catalog.list();
            if (this.closeVersion !== versionBefore && attempt < MAX_LIST_RETRIES) {
                continue;
            }
            if (this.closeVersion !== versionBefore) {
                this.logger.warn(
                    { retries: MAX_LIST_RETRIES },
                    "catalog snapshot observed concurrent session close across max retries",
                );
            }
            const active = [...this.active.values()].map((entry) => this.summarizeEntry(entry));
            const sessions = mergeSessionSummaries(disk.sessions, active);
            if (!this.catalogSeeded) {
                for (const summary of sessions) {
                    this.publishedCatalog.set(summary.id, summary);
                }
                this.catalogSeeded = true;
            }
            return {
                cursor: this.catalogBuffer.currentCursor,
                snapshot: {
                    sessions,
                    updatedAtMs: disk.updatedAtMs,
                },
            };
        }
        throw new Error("Unreachable catalog snapshot retry exit.");
    }

    private async handleCommand(
        entry: ActiveSession,
        client: SessionClient,
        command: SessionRpcCommand,
    ): Promise<void> {
        if (entry.lifecycle.phase === "closing") {
            this.sendFailure(client, command.id, command.type, "Session is closing.");
            return;
        }

        if (entry.lifecycle.phase === "starting") {
            try {
                await entry.readyPromise;
            } catch {
                this.sendFailure(client, command.id, command.type, "Session failed to initialize.");
                return;
            }
            if (this.isClosing(entry)) {
                this.sendFailure(client, command.id, command.type, "Session is closing.");
                return;
            }
        }

        try {
            switch (command.type) {
                case "abort": {
                    await entry.runtime.session.abort();
                    this.sendSuccess(client, command.id, "abort");
                    return;
                }
                case "clear_queue": {
                    this.sendSuccess(client, command.id, "clear_queue", entry.runtime.session.clearQueue());
                    return;
                }
                case "compact": {
                    const result =
                        command.customInstructions === undefined
                            ? await entry.runtime.session.compact()
                            : await entry.runtime.session.compact(command.customInstructions);
                    this.sendSuccess(client, command.id, "compact", result);
                    return;
                }
                case "follow_up": {
                    const disposition = await entry.runtime.session.followUp(command.message, command.images);
                    this.sendSuccess(client, command.id, "follow_up", { disposition });
                    return;
                }
                case "get_available_models": {
                    this.sendSuccess(client, command.id, "get_available_models", {
                        models: entry.runtime.session.getAvailableModels(),
                    });
                    return;
                }
                case "get_available_thinking_levels": {
                    this.sendSuccess(client, command.id, "get_available_thinking_levels", {
                        levels: entry.runtime.session.getAvailableThinkingLevels(),
                    });
                    return;
                }
                case "get_state": {
                    this.sendSuccess(client, command.id, "get_state", this.buildState(entry));
                    return;
                }
                case "prompt": {
                    // prompt() resolves after the whole run; acknowledge acceptance as soon as the
                    // SDK reports its preflight disposition, and report preflight rejections.
                    let preflightSucceeded = false;
                    const promise = entry.runtime.session.prompt(command.message, {
                        preflightResult: (disposition) => {
                            preflightSucceeded = true;
                            this.sendSuccess(client, command.id, "prompt", { disposition });
                        },
                        ...(command.images === undefined ? {} : { images: command.images }),
                        ...(command.streamingBehavior === undefined
                            ? {}
                            : { streamingBehavior: command.streamingBehavior }),
                    });
                    void promise
                        .catch((error: unknown) => {
                            if (!preflightSucceeded) {
                                this.sendFailure(client, command.id, "prompt", errorMessage(error));
                                return;
                            }
                            this.logger.warn(
                                { err: error, sessionId: entry.sessionId },
                                "prompt failed after it was accepted",
                            );
                        })
                        .finally(() => {
                            this.touch(entry);
                        });
                    return;
                }
                case "set_model": {
                    const model = await entry.runtime.session.setModel(command.provider, command.modelId);
                    this.emitTrackedStateDiff(entry, { model });
                    this.sendSuccess(client, command.id, "set_model", model);
                    return;
                }
                case "set_session_name": {
                    const name = command.name.trim();
                    if (name.length === 0) {
                        this.sendFailure(client, command.id, "set_session_name", "Session name cannot be empty.");
                        return;
                    }
                    entry.runtime.session.setSessionName(name);
                    this.emitSessionUpdated(entry);
                    this.sendSuccess(client, command.id, "set_session_name");
                    return;
                }
                case "set_thinking_level": {
                    entry.runtime.session.setThinkingLevel(command.level);
                    this.sendSuccess(client, command.id, "set_thinking_level", {
                        level: entry.runtime.session.getState().thinkingLevel,
                    });
                    return;
                }
                case "steer": {
                    const disposition = await entry.runtime.session.steer(command.message, command.images);
                    this.sendSuccess(client, command.id, "steer", { disposition });
                    return;
                }
                default:
                    return assertNever(command);
            }
        } catch (error) {
            this.sendFailure(client, command.id, command.type, errorMessage(error));
        }
    }

    private async handleMessage(
        entry: ActiveSession,
        client: SessionClient,
        message: SessionWsClientMessage,
    ): Promise<void> {
        switch (message.type) {
            case "rpc:command":
                await this.handleCommand(entry, client, message.command);
                return;
            case "rpc:ui_response": {
                const result = entry.uiBridge.handleResponse(message.response);
                if (!result.ok && result.reason === "mismatched") {
                    this.sendError(
                        client,
                        "invalid_request",
                        `Response does not match pending dialog ${message.response.id}.`,
                        message.response.id,
                    );
                }
                return;
            }
            default:
                assertNever(message);
        }
    }

    /** Restart the idle countdown when the last dialog resolves and no client is attached. */
    private handlePendingChange(sessionId: SessionId): void {
        const entry = this.active.get(sessionId);
        if (entry === undefined || entry.lifecycle.phase !== "open") {
            return;
        }
        if (entry.clients.size === 0) {
            this.touch(entry);
        }
        this.flushPendingExternalSync(entry);
    }

    private handleSessionEvent(entry: ActiveSession, event: AgentSessionEvent): void {
        if (event.type === "message_start") {
            entry.liveMessage = event.message.role === "assistant" ? event.message : null;
        } else if (event.type === "message_update") {
            if (event.message.role === "assistant") {
                entry.liveMessage = event.message;
            }
        } else if (event.type === "message_end") {
            if (event.message.role === "assistant") {
                entry.liveMessage = null;
            } else if (event.message.role === "user" && entry.firstMessage === null) {
                entry.firstMessage = extractUserMessageText(event.message.content);
            }
        } else if (event.type === "agent_settled") {
            entry.liveMessage = null;
        }

        let wire: JsonAgentSessionEvent;
        try {
            wire = toWireSessionEvent(event);
        } catch (error) {
            this.logger.warn({ err: error, sessionId: entry.sessionId }, "failed to convert session event");
            return;
        }

        if (wire.type === "message_update") {
            entry.pendingStreamDelta = bufferAssistantStreamDelta(
                entry.pendingStreamDelta,
                wire,
                this.streamCoalesceMs,
                () => this.scheduleStreamFlush(entry),
                entry.syncHost,
            );
        } else {
            this.flushEntryStreamDelta(entry);
            publishAgentEvent(entry.syncHost, wire);
        }

        entry.lastActivityMs = this.nowMs();
        if (event.type !== "message_update") {
            this.emitTrackedStateDiff(entry);
        }

        if (
            event.type === "agent_start" ||
            event.type === "agent_end" ||
            event.type === "agent_settled" ||
            event.type === "message_end" ||
            event.type === "compaction_start" ||
            event.type === "compaction_end"
        ) {
            this.emitSessionUpdated(entry);
        }

        if (event.type === "agent_settled" || event.type === "compaction_end") {
            this.touch(entry);
            this.flushPendingExternalSync(entry);
        }
    }

    private isClosing(entry: ActiveSession): boolean {
        return entry.lifecycle.phase === "closing";
    }

    private isEntryBusy(entry: ActiveSession): boolean {
        if (entry.lifecycle.phase !== "open") {
            return true;
        }
        const state = entry.runtime.session.getState();
        return state.isStreaming || state.isCompacting || entry.uiBridge.hasPending();
    }

    private isEntryClosing(entry: ActiveSession): boolean {
        return entry.lifecycle.phase === "closing";
    }

    private isRegistryDisposed(): boolean {
        return this.disposed;
    }

    private async openHandle(id: SessionId): Promise<ActiveSessionHandle> {
        for (;;) {
            this.assertUsable();
            const active = this.active.get(id);
            if (active !== undefined) {
                if (active.lifecycle.phase !== "closing") {
                    return this.createHandle(active);
                }
                try {
                    await active.lifecycle.closePromise;
                } catch (error) {
                    this.logger.warn({ err: error, sessionId: id }, "waited on failed session close before reopening");
                }
                continue;
            }

            const inFlight = this.opening.get(id);
            if (inFlight !== undefined) {
                return inFlight;
            }

            const promise = this.openInternal(id);
            this.opening.set(id, promise);
            void promise.then(
                () => {
                    this.opening.delete(id);
                },
                () => {
                    this.opening.delete(id);
                },
            );
            return promise;
        }
    }

    private async openInternal(id: SessionId): Promise<ActiveSessionHandle> {
        const resolution = await this.catalog.resolveById(id);
        switch (resolution.kind) {
            case "found": {
                const resolved = resolution.session;
                const sessionDir = resolved.root.isCustom ? resolved.root.dir : undefined;
                const sessionManager = SessionManager.open(resolved.realPath, sessionDir);
                const runtime = await this.runtimeFactory({
                    agentDir: this.agentDir,
                    cwd: sessionManager.getCwd(),
                    sessionDir,
                    sessionManager,
                });
                const initialDiskFile: TrackedDiskFile = {
                    kind: "persisted",
                    realPath: resolved.realPath,
                    stamp: {
                        ctimeMs: resolved.ctimeMs,
                        ino: resolved.ino,
                        mtimeMs: resolved.mtimeMs,
                        sizeBytes: resolved.sizeBytes,
                    },
                };
                return this.registerRuntime(id, runtime, resolved.sizeBytes, initialDiskFile);
            }
            case "oversized":
                this.logger.warn(
                    { sessionId: id, size: resolution.sizeBytes },
                    "refused to open an oversized session file",
                );
                throw new SessionRegistryError("not_found", "Session not found.");
            case "missing":
                throw new SessionRegistryError("not_found", "Session not found.");
            default:
                return assertNever(resolution);
        }
    }

    private pendingUiRemainingMs(entry: ActiveSession): number | undefined {
        if (!entry.uiBridge.hasPending() || this.pendingUiTimeoutMs === null) {
            return undefined;
        }
        const anchor = Math.max(entry.lastClientDetachMs ?? 0, entry.uiBridge.lastPendingAtMs ?? 0);
        return Math.max(0, anchor + this.pendingUiTimeoutMs - this.nowMs());
    }

    private publishEntriesAppendedWithSizeGuard(
        entry: ActiveSession,
        baseEntryCount: number,
        appended: readonly FileEntry[],
        totalCount: number,
    ): void {
        const entriesVersion = this.catalog.entriesVersion;
        if (shouldOffloadPayload({ itemCount: appended.length })) {
            entry.syncHost.publish({
                baseEntryCount,
                entries: { meta: { entryCount: totalCount }, mode: "http" },
                entriesVersion,
                kind: "entries_appended",
            });
            return;
        }

        const inlineDelta: SessionDelta = {
            baseEntryCount,
            entries: { data: appended, mode: "inline" },
            entriesVersion,
            kind: "entries_appended",
        };
        const serializedBytes = Buffer.byteLength(JSON.stringify(inlineDelta), "utf8");
        if (!shouldOffloadPayload({ serializedBytes })) {
            entry.syncHost.publish(inlineDelta, serializedBytes);
            return;
        }

        entry.syncHost.publish({
            baseEntryCount,
            entries: { meta: { entryCount: totalCount }, mode: "http" },
            entriesVersion,
            kind: "entries_appended",
        });
    }

    private publishSessionClosed(sessionId: SessionId, persisted: boolean, diskSummary?: SessionSummary): void {
        if (this.disposed) {
            return;
        }
        if (persisted) {
            if (diskSummary !== undefined) {
                const previous = this.publishedCatalog.get(sessionId);
                this.publishedCatalog.set(sessionId, diskSummary);
                if (previous !== undefined) {
                    const delta = diffSessionSummaryForCatalog(previous, diskSummary);
                    if (delta === null) {
                        return;
                    }
                    if (delta.op === "patch") {
                        // Always include runtimeState and attachedClients in the close patch so
                        // clients observing a close transition always receive the idle reset.
                        this.catalogHost.publish({
                            id: sessionId,
                            op: "patch",
                            patch: {
                                ...delta.patch,
                                attachedClients: 0,
                                runtimeState: "idle",
                            },
                        });
                        return;
                    }
                    this.catalogHost.publish(delta);
                    return;
                }
            }
            const existing = this.publishedCatalog.get(sessionId);
            if (existing !== undefined) {
                this.publishedCatalog.set(sessionId, {
                    ...existing,
                    attachedClients: 0,
                    runtimeState: "idle",
                });
            }
            this.catalogHost.publish({
                id: sessionId,
                op: "patch",
                patch: {
                    attachedClients: 0,
                    runtimeState: "idle",
                },
            });
            return;
        }
        this.publishedCatalog.delete(sessionId);
        this.catalogHost.publish({
            id: sessionId,
            op: "remove",
        });
    }

    private publishSessionDelta(sessionId: SessionId, delta: SessionDelta): void {
        const entry = this.active.get(sessionId);
        if (entry === undefined) {
            return;
        }
        this.flushEntryStreamDelta(entry);
        entry.syncHost.publish(delta);
    }

    private reapIdle(entry: ActiveSession): void {
        if (
            this.disposed ||
            this.active.get(entry.sessionId) !== entry ||
            entry.lifecycle.phase !== "open" ||
            entry.clients.size > 0
        ) {
            return;
        }

        // Evaluate finite pending-dialog timeouts before checking streaming state: a tool blocked on
        // a dialog keeps `isStreaming` true while waiting for the user.
        if (this.pendingUiRemainingMs(entry) === 0) {
            void this.closeSession(entry.sessionId).catch((error: unknown) => {
                this.logger.warn(
                    { err: error, sessionId: entry.sessionId },
                    "failed to reclaim session with expired pending dialog",
                );
            });
            return;
        }

        const state = entry.runtime.session.getState();
        if (state.isStreaming || state.isCompacting || entry.uiBridge.hasPending()) {
            this.touch(entry);
            return;
        }

        void this.closeSession(entry.sessionId).catch((error: unknown) => {
            this.logger.warn({ err: error, sessionId: entry.sessionId }, "failed to reclaim idle session");
        });
    }

    private recordLocalDiskWrite(entry: ActiveSession): void {
        entry.localWriteSeq += 1;
        if (entry.diskFile.kind === "ephemeral") {
            return;
        }
        try {
            // Capture the post-write stamp synchronously inside the append hook so `SessionManager`'s
            // synchronous `appendFileSync` does not trigger a false external-change reload.
            // Persisted entries already track their canonical `realPath`, skipping repeat `realpathSync`.
            const realPath =
                entry.diskFile.kind === "persisted"
                    ? entry.diskFile.realPath
                    : realpathSync(entry.diskFile.expectedPath);
            const stats = statSync(realPath);
            if (!stats.isFile()) {
                return;
            }
            entry.diskFile = {
                kind: "persisted",
                realPath,
                stamp: {
                    ctimeMs: stats.ctimeMs,
                    ino: stats.ino,
                    mtimeMs: stats.mtimeMs,
                    sizeBytes: stats.size,
                },
            };
            entry.diskSizeBytes = stats.size;
        } catch {
            // Setup entries before the first conversation message leave the file unflushed on disk.
        }
    }

    private async registerRuntime(
        sessionId: SessionId,
        runtime: ManagedRuntime,
        diskSizeBytes: number | undefined,
        initialDiskFile: TrackedDiskFile,
    ): Promise<ActiveSessionHandle> {
        if (this.disposed) {
            await runtime.dispose().catch((error: unknown) => {
                this.logger.warn({ err: error, sessionId }, "failed to dispose runtime after shutdown");
            });
            throw new Error("Session registry is disposed.");
        }

        const session = runtime.session;
        if (session.sessionId !== sessionId) {
            await runtime.dispose().catch((error: unknown) => {
                this.logger.warn({ err: error, sessionId }, "failed to dispose mismatched runtime");
            });
            throw new Error(`Session id mismatch: expected ${sessionId}, runtime reported ${session.sessionId}.`);
        }

        const runtimeId = parseSyncEpoch<"session">(randomUUID());
        if (runtimeId === null) {
            throw new Error("Generated invalid session runtime id.");
        }
        const ready = Promise.withResolvers<void>();
        const buffer = new ReplayRingBuffer<"session", SessionDelta>({ epoch: runtimeId });
        const uiBridge = new SessionUiBridge(sessionId, (delta) => this.publishSessionDelta(sessionId, delta), {
            nowMs: this.nowMs,
            onPendingChange: () => {
                this.handlePendingChange(sessionId);
            },
        });
        const now = this.nowMs();
        const initialEntries = session.getEntries();
        const initialState = session.getState();
        const header = initialEntries[0]?.type === "session" ? initialEntries[0] : null;
        const parsedCreatedAtMs = header === null ? Number.NaN : Date.parse(header.timestamp);
        const syncHost = new SyncStreamHost<
            "session",
            SessionSnapshot,
            SessionDelta,
            SessionPrefixAnchor,
            SessionCloseCode
        >({
            buffer,
            getSnapshot: (hint) => this.buildSessionSnapshot(sessionId, hint),
            logger: this.logger,
        });
        const entry: ActiveSession = {
            clients: new Set(),
            createdAtMs: Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : now,
            cwd: session.getCwd(),
            diskFile: initialDiskFile,
            diskSizeBytes,
            firstMessage: firstUserMessageText(initialEntries),
            flushScheduled: false,
            hasParent: header?.parentSession !== undefined && header.parentSession.length > 0,
            idleTimer: undefined,
            lastActivityMs: now,
            lastBroadcastEntryCount: initialEntries.length,
            lastClientDetachMs: undefined,
            lastSummary: null,
            lastTrackedState: {
                autoCompactionEnabled: initialState.autoCompactionEnabled,
                contextUsage: initialState.contextUsage,
                followUpMode: initialState.followUpMode,
                messageCount: initialState.messageCount,
                routedModel: initialState.routedModel,
                steeringMode: initialState.steeringMode,
            },
            lifecycle: { phase: "starting" },
            liveMessage: null,
            localWriteSeq: 0,
            pendingExternalSync: "none",
            pendingStreamDelta: { kind: "idle" },
            readyPromise: ready.promise,
            runtime,
            sessionId,
            syncHost,
            uiBridge,
            unsubscribe: () => {},
            unsubscribeEntries: () => {},
        };
        const initialSummary = this.summarizeEntry(entry);
        entry.lastSummary = initialSummary;

        // The entry is visible while extensions bind so clients can answer session_start dialogs.
        // Commands other than extension_ui_response wait for readyPromise in handleCommand().
        this.active.set(sessionId, entry);
        this.emitSessionUpserted(entry, initialSummary);
        entry.unsubscribe = session.subscribe((event) => {
            this.handleSessionEvent(entry, event);
        });
        entry.unsubscribeEntries =
            session.onEntryAppended?.(() => {
                this.recordLocalDiskWrite(entry);
                this.scheduleFlushAppendedEntries(entry);
            }) ?? (() => {});
        void ready.promise.catch(() => {
            // Commands and closeSession await the original promise; this only prevents an
            // unhandled rejection from the background bind task.
        });
        void this.bindRuntime(entry, ready);
        return this.createHandle(entry);
    }

    private async resolvePersistedOnClose(
        sessionId: SessionId,
        hadDiskFile: boolean,
    ): Promise<{ readonly persisted: boolean; readonly summary?: SessionSummary | undefined }> {
        if (this.disposed) {
            return { persisted: hadDiskFile };
        }
        try {
            const resolution = await this.catalog.resolveById(sessionId);
            switch (resolution.kind) {
                case "found":
                    return { persisted: true, summary: resolution.session.summary };
                case "missing":
                    return { persisted: false };
                case "oversized":
                    return { persisted: true };
                default:
                    return assertNever(resolution);
            }
        } catch (error) {
            this.logger.warn({ err: error, sessionId }, "failed to check disk session after runtime close");
            return { persisted: hadDiskFile };
        }
    }

    private async runReconcilePass(
        reasons: ReadonlySet<WatchTriggerReason>,
        syncControls?: ReconcileSyncControls,
    ): Promise<void> {
        if (this.isRegistryDisposed()) {
            return;
        }
        // Snapshot active entries and their local write sequence before scanning disk so a local
        // Pivia write occurring while `catalog.scan()` is awaiting I/O cannot be misclassified
        // against the pre-write scan result.
        const beforeScan = new Map<SessionId, { readonly entry: ActiveSession; readonly localWriteSeq: number }>();
        for (const [id, entry] of this.active) {
            beforeScan.set(id, { entry, localWriteSeq: entry.localWriteSeq });
        }

        const diskScan = await this.catalog.scan();
        if (this.isRegistryDisposed()) {
            return;
        }

        if (diskScan.incomplete) {
            syncControls?.preserveTargets();
        } else {
            const nextTargets = targetsFromCatalogSnapshot(diskScan);
            if (syncControls !== undefined) {
                syncControls.setTargets(nextTargets);
            } else {
                this.diskWatcher?.applyTargets(nextTargets);
            }
        }

        const diskById = new Map(diskScan.entries.map((entry) => [entry.summary.id, entry]));

        for (const [id, snapshot] of beforeScan) {
            if (this.isRegistryDisposed()) {
                return;
            }
            const entry = snapshot.entry;
            if (this.active.get(id) !== entry || entry.lifecycle.phase === "closing") {
                continue;
            }
            if (entry.localWriteSeq !== snapshot.localWriteSeq) {
                continue;
            }
            const change = detectActiveDiskChange(entry.diskFile, diskById.get(id));
            switch (change.kind) {
                case "deleted": {
                    if (entry.diskFile.kind !== "persisted") {
                        break;
                    }
                    const deletedOnDisk = await this.verifyDeletedOnDisk(entry.diskFile.realPath);
                    if (
                        this.isRegistryDisposed() ||
                        this.active.get(id) !== entry ||
                        this.isEntryClosing(entry) ||
                        entry.localWriteSeq !== snapshot.localWriteSeq ||
                        !deletedOnDisk
                    ) {
                        continue;
                    }
                    await this.closeSession(id, {
                        closeCode: SESSION_CLOSE_CODE.sessionNotFound,
                        closeReason: "Session deleted on disk",
                        force: true,
                    });
                    break;
                }
                case "modified":
                    if (this.isEntryBusy(entry)) {
                        if (entry.pendingExternalSync !== "reload_when_idle") {
                            entry.pendingExternalSync = "reload_when_idle";
                            this.logger.warn({ sessionId: id }, "deferred external session reload until idle");
                        }
                    } else {
                        await this.closeSession(id, {
                            closeCode: WS_CLOSE_CODE.goingAway,
                            closeReason: "Session updated on disk",
                            force: entry.clients.size === 0,
                        });
                    }
                    break;
                case "unchanged":
                    break;
                default:
                    assertNever(change);
            }
        }

        if (this.isRegistryDisposed()) {
            return;
        }

        const activeSummaries = [...this.active.values()].map((entry) => this.summarizeEntry(entry));
        const merged = mergeCatalogEntries(diskScan.entries, activeSummaries);
        const nextMap = new Map(merged.map((summary) => [summary.id, summary]));

        if (!this.catalogSeeded) {
            // Seed pre-existing disk entries on initial startup without advancing `catalogBuffer.seq`
            // so initial cold workspace snapshots keep `seq = 0` even when a client attached during
            // the startup scan.
            if (reasons.has("startup")) {
                this.publishedCatalog.clear();
                for (const [id, summary] of nextMap) {
                    this.publishedCatalog.set(id, summary);
                }
                this.catalogSeeded = true;
                return;
            }
            this.catalogSeeded = true;
        }

        if (diskScan.incomplete) {
            // Preserve previously known entries omitted by a partial scan so a clean scan later
            // can still detect genuine deletions instead of emitting spurious removals now.
            for (const [id, previousSummary] of this.publishedCatalog) {
                if (!nextMap.has(id)) {
                    nextMap.set(id, previousSummary);
                }
            }
        }

        const deltas = diffCatalogSnapshots(this.publishedCatalog, nextMap, {
            suppressRemovals: diskScan.incomplete,
        });
        this.publishedCatalog.clear();
        for (const [id, summary] of nextMap) {
            this.publishedCatalog.set(id, summary);
        }
        for (const delta of deltas) {
            this.catalogHost.publish(delta);
        }
    }

    private runSafeTeardownStep(sessionId: SessionId, label: string, fn: () => void): void {
        try {
            fn();
        } catch (error) {
            this.logger.warn({ err: error, sessionId }, label);
        }
    }

    private scheduleFlushAppendedEntries(entry: ActiveSession): void {
        if (entry.lifecycle.phase === "closing" || entry.flushScheduled) {
            return;
        }
        entry.flushScheduled = true;
        queueMicrotask(() => {
            entry.flushScheduled = false;
            if (entry.lifecycle.phase === "closing" || this.active.get(entry.sessionId) !== entry) {
                return;
            }
            const currentCount = entry.runtime.session.getEntryCount();
            if (currentCount <= entry.lastBroadcastEntryCount) {
                return;
            }
            const allEntries = entry.runtime.session.getEntries();
            const baseEntryCount = entry.lastBroadcastEntryCount;
            const appended = allEntries.slice(baseEntryCount);
            entry.lastBroadcastEntryCount = allEntries.length;
            if (entry.firstMessage === null && appended.length > 0) {
                entry.firstMessage = firstUserMessageText(appended);
            }
            if (appended.length === 0) {
                return;
            }
            this.flushEntryStreamDelta(entry);
            this.publishEntriesAppendedWithSizeGuard(entry, baseEntryCount, appended, allEntries.length);
        });
    }

    private scheduleStreamFlush(entry: ActiveSession): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => {
            if (entry.lifecycle.phase === "closing" || this.active.get(entry.sessionId) !== entry) {
                entry.pendingStreamDelta = { kind: "idle" };
                return;
            }
            this.flushEntryStreamDelta(entry);
        }, this.streamCoalesceMs);
        timer.unref();
        return timer;
    }

    private sendClient(client: SessionClient, message: SessionWsServerMessage): void {
        try {
            if (client.sendRaw !== undefined) {
                client.sendRaw(JSON.stringify(message));
            } else {
                client.send(message);
            }
        } catch (error) {
            this.logger.warn({ err: error }, "failed to send websocket message");
        }
    }

    private sendError(client: SessionClient, code: string, message: string, id?: string): void {
        this.sendClient(client, { code, message, type: "rpc:error", ...(id === undefined ? {} : { id }) });
    }

    private sendFailure(
        client: SessionClient,
        id: string | undefined,
        command: SessionWsCommandName,
        error: string,
    ): void {
        this.sendClient(client, {
            command,
            success: false,
            type: "rpc:response",
            ...(id === undefined ? {} : { id }),
            error,
        });
    }

    private sendSuccess(
        client: SessionClient,
        id: string | undefined,
        command: SessionWsCommandName,
        data?: unknown,
    ): void {
        const message: SessionRpcServerMessage = {
            command,
            success: true,
            type: "rpc:response",
            ...(id === undefined ? {} : { id }),
            ...(data === undefined ? {} : { data }),
        };
        this.sendClient(client, message);
    }

    private summarizeEntry(entry: ActiveSession): SessionSummary {
        const session = entry.runtime.session;
        const state = session.getState();
        const runtimeState: SessionRuntimeState =
            entry.lifecycle.phase === "starting"
                ? "starting"
                : entry.lifecycle.phase === "closing"
                  ? "closing"
                  : toRuntimeState(state);

        return {
            attachedClients: entry.clients.size,
            createdAtMs: entry.createdAtMs,
            cwd: entry.cwd,
            firstMessage: entry.firstMessage ?? "(no messages)",
            hasParent: entry.hasParent,
            id: entry.sessionId,
            messageCount: state.messageCount,
            modifiedAtMs: entry.lastActivityMs,
            name: session.getName(),
            runtimeState,
        };
    }

    /**
     * Schedule idle reclamation, or keep the runtime alive while a client is attached.
     * Pending dialogs pause idle reclamation; with a finite `pendingUiTimeoutMs`, the timer is
     * shortened to the remaining dialog grace period even when the run reports streaming.
     */
    private touch(entry: ActiveSession): void {
        if (this.idleTimeoutMs <= 0 || this.disposed || entry.lifecycle.phase !== "open") {
            return;
        }
        this.clearIdleTimer(entry);
        if (entry.clients.size > 0) {
            return;
        }

        let delay = this.idleTimeoutMs;
        const pendingRemaining = this.pendingUiRemainingMs(entry);
        if (pendingRemaining !== undefined) {
            delay = Math.min(delay, pendingRemaining);
        }

        const timer = setTimeout(() => {
            entry.idleTimer = undefined;
            this.reapIdle(entry);
        }, delay);
        timer.unref();
        entry.idleTimer = timer;
    }

    private async verifyDeletedOnDisk(realPath: string): Promise<boolean> {
        try {
            const stats = await stat(realPath);
            return !stats.isFile();
        } catch (error) {
            return isMissingFsError(error);
        }
    }
}

/** Raised for request-level failures that the routes translate into protocol errors. */
export class SessionRegistryError extends Error {
    readonly code: SessionRegistryErrorCode;

    constructor(code: SessionRegistryErrorCode, message: string) {
        super(message);
        this.name = "SessionRegistryError";
        this.code = code;
    }
}

/**
 * Buffers consecutive `text_delta` / `thinking_delta` events on the same content index within a
 * session, flushing any incompatible buffered delta first.
 */
function bufferAssistantStreamDelta(
    pending: PendingStreamDelta,
    event: Extract<JsonAgentSessionEvent, { type: "message_update" }>,
    coalesceMs: number,
    scheduleFlush: () => ReturnType<typeof setTimeout>,
    syncHost: SyncStreamHost<"session", SessionSnapshot, SessionDelta, SessionPrefixAnchor, SessionCloseCode>,
): PendingStreamDelta {
    const assistantEvent = event.assistantMessageEvent;
    if (coalesceMs <= 0 || (assistantEvent.type !== "text_delta" && assistantEvent.type !== "thinking_delta")) {
        const nextPending = flushPendingStreamDelta(pending, syncHost);
        publishAgentEvent(syncHost, event);
        return nextPending;
    }

    if (
        pending.kind === "buffered" &&
        pending.deltaType === assistantEvent.type &&
        pending.contentIndex === assistantEvent.contentIndex
    ) {
        return {
            contentIndex: pending.contentIndex,
            delta: pending.delta + assistantEvent.delta,
            deltaType: pending.deltaType,
            kind: "buffered",
            timer: pending.timer,
            usage: event.usage,
        };
    }

    flushPendingStreamDelta(pending, syncHost);
    return {
        contentIndex: assistantEvent.contentIndex,
        delta: assistantEvent.delta,
        deltaType: assistantEvent.type,
        kind: "buffered",
        timer: scheduleFlush(),
        usage: event.usage,
    };
}

function contextUsageEquals(first: ContextUsage | null, second: ContextUsage | null): boolean {
    if (first === null || second === null) {
        return first === second;
    }
    return (
        first.tokens === second.tokens &&
        first.contextWindow === second.contextWindow &&
        first.percent === second.percent
    );
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function extractUserMessageText(content: readonly { text?: string; type: string }[] | string): null | string {
    if (typeof content === "string") {
        return content.length > 0 ? content : null;
    }
    const text = content
        .filter(
            (block): block is { text: string; type: "text" } => block.type === "text" && typeof block.text === "string",
        )
        .map((block) => block.text)
        .join(" ");
    return text.length > 0 ? text : null;
}

/** First user message text, matching the SDK session list placeholder rules. */
function firstUserMessageText(entries: readonly FileEntry[]): null | string {
    for (const entry of entries) {
        if (entry.type !== "message" || entry.message.role !== "user") {
            continue;
        }
        const text = extractUserMessageText(entry.message.content);
        if (text !== null) {
            return text;
        }
    }
    return null;
}

/** Flushes any buffered `text_delta` / `thinking_delta` on `entry` before emitting a following wire frame. */
function flushPendingStreamDelta(
    pending: PendingStreamDelta,
    syncHost: SyncStreamHost<"session", SessionSnapshot, SessionDelta, SessionPrefixAnchor, SessionCloseCode>,
): PendingStreamDelta {
    if (pending.kind === "idle") {
        return pending;
    }
    clearTimeout(pending.timer);
    const assistantMessageEvent: Extract<JsonAgentSessionEvent, { type: "message_update" }>["assistantMessageEvent"] =
        pending.deltaType === "text_delta"
            ? { contentIndex: pending.contentIndex, delta: pending.delta, type: "text_delta" }
            : { contentIndex: pending.contentIndex, delta: pending.delta, type: "thinking_delta" };
    publishAgentEvent(syncHost, {
        assistantMessageEvent,
        type: "message_update",
        usage: pending.usage,
    });
    return { kind: "idle" };
}

function isEnoentError(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function publishAgentEvent(
    syncHost: SyncStreamHost<"session", SessionSnapshot, SessionDelta, SessionPrefixAnchor, SessionCloseCode>,
    event: JsonAgentSessionEvent,
): void {
    syncHost.publish({ event, kind: "agent_event" });
}

/** Resolve and validate a working directory for a new session. */
async function resolveSessionCwd(
    cwd: string,
    createDirectory: boolean,
    logger: SessionRegistryLogger,
): Promise<string> {
    if (cwd.trim() === "" || !isAbsolute(cwd)) {
        throw new SessionRegistryError("invalid_request", "Session cwd must be an absolute directory path.");
    }
    let realCwd: string;
    try {
        realCwd = await realpath(cwd);
    } catch (error) {
        if (isEnoentError(error)) {
            if (!createDirectory) {
                throw new SessionRegistryError("directory_not_found", "Session cwd does not exist.");
            }
            try {
                await mkdir(cwd, { recursive: true });
                realCwd = await realpath(cwd);
            } catch (mkdirError) {
                logger.warn({ cwd, err: mkdirError }, "failed to create session cwd");
                throw new SessionRegistryError("invalid_request", "Failed to create session cwd.");
            }
        } else {
            logger.warn({ cwd, err: error }, "session cwd is not accessible");
            throw new SessionRegistryError("invalid_request", "Session cwd is not accessible.");
        }
    }
    let stats: Stats;
    try {
        stats = await stat(realCwd);
    } catch (error) {
        logger.warn({ cwd: realCwd, err: error }, "failed to stat session cwd");
        throw new SessionRegistryError("invalid_request", "Session cwd is not accessible.");
    }
    if (!stats.isDirectory()) {
        throw new SessionRegistryError("invalid_request", "Session cwd is not a directory.");
    }
    return realCwd;
}

function routedModelEquals(first: null | SessionRoutedModel, second: null | SessionRoutedModel): boolean {
    if (first === null || second === null) {
        return first === second;
    }
    return (
        first.model.provider === second.model.provider &&
        first.model.id === second.model.id &&
        first.model.name === second.model.name &&
        first.model.contextWindow === second.model.contextWindow &&
        first.model.reasoning === second.model.reasoning &&
        first.thinkingLevel === second.thinkingLevel
    );
}

function toRuntimeState(state: ManagedSessionState): SessionRuntimeState {
    if (state.isCompacting) {
        return "compacting";
    }
    if (state.isStreaming) {
        return "streaming";
    }
    return "idle";
}
