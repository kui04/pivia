import type { SessionBranchRequest, SessionId, SessionRuntimeState, SessionState } from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";

import type { Logger } from "../logger.ts";
import type { SessionRuntimeFacts } from "../workspace/wire/index.ts";

import { branchSession, type SessionBranchOutcome } from "./branch.ts";
import {
    type OpenSessionRuntimeOptions,
    SessionRuntime,
    type SessionRuntimeEvent,
    type SessionRuntimeHooks,
    type SessionSwitchHandler,
} from "./runtime.ts";

export type { SessionBranchOutcome } from "./branch.ts";

/** One client's attachment to a hosted session. */
export interface SessionAttachment {
    /** Release this client. Safe to call more than once. */
    detach(): void;
    readonly runtime: SessionRuntime;
}

/** Options for {@link SessionRegistry}. */
export interface SessionRegistryOptions {
    /** Global config directory the runtime reads settings, credentials, and extensions from. */
    readonly agentDir: string;
    /** File that holds a session, as the catalog last found it. */
    readonly locate: (id: SessionId) => string | undefined;
    readonly logger: Logger;
    /** Opens one runtime; tests replace it to drive the lifecycle without the Pi SDK. */
    readonly openRuntime?: ((options: OpenSessionRuntimeOptions) => Promise<SessionRuntime>) | undefined;
    /** Reports the fields of a session row that no file can describe. */
    readonly publishFacts: (id: SessionId, facts: SessionRuntimeFacts) => void;
    /** Records where a session file this registry wrote lives, before any scan has seen it. */
    readonly rememberFile: (id: SessionId, path: string) => Promise<void>;
    /** Session directory the SDK creates and finds files in; `undefined` keeps its default. */
    readonly sessionDir?: string | undefined;
}

/** One live hosted session and the clients attached to it. */
interface ActiveSlot {
    clients: number;
    id: SessionId;
    readonly runtime: SessionRuntime;
    runtimeState: SessionRuntimeState;
    unsubscribe: () => void;
}

/** Lifecycle state of one session id inside {@link SessionRegistry}. */
type SlotEntry =
    | { readonly promise: Promise<ActiveSlot | null>; readonly state: "opening" }
    | { readonly promise: Promise<void>; readonly slot: ActiveSlot; readonly state: "closing" }
    | { readonly slot: ActiveSlot; readonly state: "active" };

/**
 * Every hosted session runtime, keyed by the session it holds.
 *
 * A runtime is opened by the first client that needs it and released once no client is left and no
 * run is going; a run keeps working after the last client leaves, which the catalog shows as
 * `runtimeState: "streaming"` with `attachedClients: 0`. One file is never opened twice, because Pi
 * does not lock session files and a second runtime would overwrite the first one's leaf.
 *
 * The registry reports `idle`, `streaming`, `compacting`, and `closing`, never `starting`.
 */
export class SessionRegistry {
    #closed = false;
    readonly #entries = new Map<SessionId, SlotEntry>();
    readonly #logger: Logger;
    readonly #open: (options: OpenSessionRuntimeOptions) => Promise<SessionRuntime>;
    readonly #options: SessionRegistryOptions;

    constructor(options: SessionRegistryOptions) {
        this.#options = options;
        this.#logger = options.logger;
        this.#open = options.openRuntime ?? ((runtimeOptions) => SessionRuntime.open(runtimeOptions));
    }

    /**
     * Attach one client to a session, opening its runtime when no other client holds it.
     *
     * Returns `null` when no session file holds `id`. The returned handle detaches this client once;
     * the runtime is released after the last client leaves and nothing runs any more.
     */
    async attach(id: SessionId): Promise<null | SessionAttachment> {
        this.#assertUsable();
        const slot = await this.#resolve(id);
        if (slot === null) {
            return null;
        }
        slot.clients += 1;
        this.#publish(slot);
        this.#logger.debug({ attachedClients: slot.clients, sessionId: slot.id }, "session runtime attached");
        return this.#attachment(slot);
    }

    /**
     * Write a new session file that holds one path of an existing session.
     *
     * @see {@link branchSession}
     */
    async branch(id: SessionId, request: SessionBranchRequest): Promise<SessionBranchOutcome> {
        this.#assertUsable();
        return await branchSession({
            id,
            openFile: (sessionId) => this.#openFile(sessionId),
            rememberFile: this.#options.rememberFile,
            request,
        });
    }

    /**
     * Create a session and attach this client to it.
     *
     * The file appears with the first message, so a session that never receives one leaves nothing
     * behind. The runtime registers under the id the SDK ends up on, which an extension may already
     * have changed while it bound.
     */
    async create(cwd: string): Promise<SessionAttachment> {
        this.#assertUsable();
        const manager = SessionManager.create(cwd, this.#options.sessionDir);
        const slot = await this.#start(manager);
        slot.clients = 1;
        this.#publish(slot);
        this.#logger.info({ cwd, sessionId: slot.id }, "session created");
        return this.#attachment(slot);
    }

    /** Release every runtime; the registry takes no client afterwards. */
    async disposeAll(): Promise<void> {
        this.#closed = true;
        // An open that was already in flight can register an active slot while earlier promises
        // settle, so keep draining until no entry remains.
        while (this.#entries.size > 0) {
            const tasks = [...this.#entries.values()].map((entry) => {
                switch (entry.state) {
                    case "active":
                        return this.#close(entry.slot);
                    case "closing":
                        return entry.promise;
                    case "opening":
                        return entry.promise.then(
                            () => {},
                            () => {},
                        );
                }
            });
            await Promise.all(tasks);
        }
    }

    /** Runtime behind `id`, or `undefined` when no client holds an active slot for it. */
    runtimeOf(id: SessionId): SessionRuntime | undefined {
        const entry = this.#entries.get(id);
        return entry?.state === "active" ? entry.slot.runtime : undefined;
    }

    #assertUsable(): void {
        if (this.#closed) {
            throw new Error("The session registry has been released.");
        }
    }

    #attachment(slot: ActiveSlot): SessionAttachment {
        let detached = false;
        return {
            detach: () => {
                if (detached) {
                    return;
                }
                detached = true;
                this.#detach(slot);
            },
            runtime: slot.runtime,
        };
    }

    #buildHooks(getSlot: () => ActiveSlot | null): SessionRuntimeHooks {
        return {
            extensionError: (error) =>
                this.#logger.warn(
                    { err: error.error, event: error.event, extensionPath: error.extensionPath },
                    "extension failed",
                ),
            listenerError: (error) => this.#logger.warn({ err: error }, "session listener failed"),
            shutdownRequested: () => {
                const slot = getSlot();
                if (slot === null) {
                    // A `session_start` handler runs before this slot exists, so there is nothing
                    // held yet that a release could free.
                    this.#logger.warn("a session asked to shut down while it was still opening");
                    return;
                }
                // Release only this runtime: the server hosts many sessions and keeps serving.
                void this.#close(slot);
            },
            switchRequest: async (path, options) => {
                const slot = getSlot();
                if (slot === null) {
                    this.#logger.warn({ path }, "refused a switch while the session was still opening");
                    return { cancelled: true };
                }
                return await this.#switchFile(slot, path, options);
            },
        };
    }

    #close(slot: ActiveSlot): Promise<void> {
        const entry = this.#entries.get(slot.id);
        if (entry?.state === "closing" && entry.slot === slot) {
            return entry.promise;
        }
        if (entry?.state !== "active" || entry.slot !== slot) {
            return Promise.resolve();
        }
        const promise = this.#dispose(slot);
        this.#entries.set(slot.id, { promise, slot, state: "closing" });
        return promise;
    }

    #detach(slot: ActiveSlot): void {
        slot.clients = Math.max(0, slot.clients - 1);
        this.#logger.debug({ attachedClients: slot.clients, sessionId: slot.id }, "session runtime detached");
        if (slot.clients > 0) {
            this.#publish(slot);
            return;
        }
        // A run keeps working in the background; its settle event releases the runtime.
        if (!slot.runtime.isIdle) {
            this.#publish(slot);
            return;
        }
        void this.#close(slot);
    }

    async #dispose(slot: ActiveSlot): Promise<void> {
        this.#options.publishFacts(slot.id, { attachedClients: 0, runtimeState: "closing" });
        try {
            await slot.runtime.dispose();
        } catch (error) {
            this.#logger.error({ err: error, sessionId: slot.id }, "failed to release a session runtime");
        } finally {
            slot.unsubscribe();
            const current = this.#entries.get(slot.id);
            if (current?.state === "closing" && current.slot === slot) {
                this.#entries.delete(slot.id);
            }
            this.#options.publishFacts(slot.id, { attachedClients: 0, runtimeState: "idle" });
            this.#logger.debug({ sessionId: slot.id }, "session runtime released");
        }
    }

    #onRuntimeEvent(slot: ActiveSlot, event: SessionRuntimeEvent): void {
        switch (event.type) {
            case "agent":
                // `agent_settled` is the SDK's own "nothing more will run" signal. Asking `isIdle`
                // here can still read false while the flag is being flipped, and no event follows.
                if (event.event.type === "agent_settled") {
                    this.#releaseIfUnattached(slot);
                }
                break;
            case "replaced":
                this.#rekey(slot, event.sessionId);
                break;
            case "state":
                this.#publishState(slot, event.state);
                break;
            default:
                break;
        }
    }

    /**
     * Read one session file through a manager of its own.
     *
     * `SessionManager.open` starts a fresh session when the file is gone or empty, so its header id
     * is the only proof that this is still the session asked for.
     */
    #openFile(id: SessionId): null | SessionManager {
        const path = this.runtimeOf(id)?.session.sessionFile ?? this.#options.locate(id);
        if (path === undefined) {
            return null;
        }
        const manager = SessionManager.open(path, this.#options.sessionDir);
        return manager.getSessionId() === id ? manager : null;
    }

    async #openFromDisk(id: SessionId): Promise<ActiveSlot | null> {
        const manager = this.#openFile(id);
        if (manager === null) {
            return null;
        }
        return await this.#start(manager);
    }

    #publish(slot: ActiveSlot): void {
        this.#options.publishFacts(slot.id, {
            attachedClients: slot.clients,
            runtimeState: slot.runtimeState,
        });
    }

    #publishState(slot: ActiveSlot, state: SessionState): void {
        const next = runtimeStateOf(state);
        if (next === slot.runtimeState) {
            return;
        }
        slot.runtimeState = next;
        this.#publish(slot);
    }

    /**
     * Register a runtime under the session it just moved to.
     *
     * An extension only replaces the conversation with a session it creates itself (`newSession`,
     * `fork`), so the new id is free. The session it left keeps its file and becomes an idle row.
     */
    #rekey(slot: ActiveSlot, nextId: SessionId): void {
        const previousId = slot.id;
        if (previousId === nextId) {
            return;
        }
        const current = this.#entries.get(previousId);
        if (current?.state !== "active" || current.slot !== slot) {
            return;
        }
        this.#entries.delete(previousId);
        slot.id = nextId;
        this.#entries.set(nextId, current);
        this.#options.publishFacts(previousId, { attachedClients: 0, runtimeState: "idle" });
        slot.runtimeState = runtimeStateOf(slot.runtime.state());
        this.#publish(slot);
        this.#logger.debug({ from: previousId, to: nextId }, "session runtime moved to another session");
    }

    #releaseIfUnattached(slot: ActiveSlot): void {
        if (slot.clients > 0) {
            return;
        }
        void this.#close(slot);
    }

    /** Find the open runtime of `id`, opening its file once when nobody holds it. */
    async #resolve(id: SessionId): Promise<ActiveSlot | null> {
        for (;;) {
            this.#assertUsable();
            const entry = this.#entries.get(id);
            if (entry === undefined) {
                const promise = this.#openFromDisk(id);
                const opening: SlotEntry = { promise, state: "opening" };
                this.#entries.set(id, opening);
                try {
                    return await promise;
                } finally {
                    // Only clear the opening marker if it was not already replaced by an active slot.
                    if (this.#entries.get(id) === opening) {
                        this.#entries.delete(id);
                    }
                }
            }
            switch (entry.state) {
                case "active":
                    return entry.slot;
                case "closing":
                    // A runtime that is disposing cannot take a client; wait until its file is free again.
                    await entry.promise;
                    break;
                case "opening":
                    return await entry.promise;
            }
        }
    }

    async #start(manager: SessionManager): Promise<ActiveSlot> {
        // The hooks need the slot, which exists only after `open` returns; an extension can already
        // call them while it binds.
        const pending: { slot: ActiveSlot | null } = { slot: null };
        const runtime = await this.#open({
            agentDir: this.#options.agentDir,
            cwd: manager.getCwd(),
            hooks: this.#buildHooks(() => pending.slot),
            manager,
        });
        if (this.#closed) {
            // A handshake that raced the shutdown has no owner left to release it.
            await runtime.dispose();
            throw new Error("The session registry has been released.");
        }
        const slot: ActiveSlot = {
            clients: 0,
            id: runtime.sessionId,
            runtime,
            // The subscription starts after `open` returns, so a flush that ran while the extensions
            // bound never reached the registry; read the state once instead of assuming idle.
            runtimeState: runtimeStateOf(runtime.state()),
            unsubscribe: () => {},
        };
        pending.slot = slot;
        this.#entries.set(slot.id, { slot, state: "active" });
        slot.unsubscribe = runtime.subscribe((event) => this.#onRuntimeEvent(slot, event));

        return slot;
    }

    /**
     * Switch one runtime to another session file, unless another runtime already writes it.
     *
     * Pi does not lock session files, so two runtimes on one file would overwrite each other's leaf.
     * The runtime reports the new session through `replaced`, which re-keys this slot.
     */
    async #switchFile(
        slot: ActiveSlot,
        path: string,
        options?: Parameters<SessionSwitchHandler>[1],
    ): Promise<{ cancelled: boolean }> {
        const target = resolve(path);
        for (const entry of this.#entries.values()) {
            if (entry.state === "opening" || entry.slot === slot) {
                continue;
            }
            const file = entry.slot.runtime.session.sessionFile;
            if (file !== undefined && resolve(file) === target) {
                this.#logger.warn({ from: slot.id, target }, "refused to switch to a session another runtime holds");
                return { cancelled: true };
            }
        }
        return await slot.runtime.switchSession(path, options);
    }
}

/** Runtime state a session row shows, derived from the state of its runtime. */
function runtimeStateOf(state: SessionState): SessionRuntimeState {
    if (state.isCompacting) {
        return "compacting";
    }
    return state.isStreaming ? "streaming" : "idle";
}
