import type { UserMessage } from "@earendil-works/pi-ai";
import type {
    SessionBranchRequest,
    SessionBranchResponse,
    SessionId,
    SessionRuntimeState,
    SessionState,
} from "@pivia/protocol";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";

import type { Logger } from "../logger.ts";
import type { SessionRuntimeFacts } from "../workspace/wire/index.ts";

import {
    type OpenSessionRuntimeOptions,
    SessionRuntime,
    type SessionRuntimeEvent,
    type SessionSwitchHandler,
} from "./runtime.ts";

/** One client's attachment to a hosted session. */
export interface SessionAttachment {
    /** Release this client. Safe to call more than once. */
    detach(): void;
    readonly runtime: SessionRuntime;
}

/** Result of one branch request, in the terms the route answers with. */
export type SessionBranchOutcome =
    | { readonly kind: "created"; readonly response: SessionBranchResponse }
    | { readonly kind: "empty" }
    | { readonly kind: "invalid"; readonly message: string }
    | { readonly kind: "not-found" };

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

/** One hosted session and the clients attached to it. */
interface Slot {
    clients: number;
    /** Disposal in progress; a client that attaches now waits for it and opens the file again. */
    closing: null | Promise<void>;
    id: SessionId;
    runtime: SessionRuntime;
    runtimeState: SessionRuntimeState;
    unsubscribe: () => void;
}

/**
 * Every hosted session runtime, keyed by the session it holds.
 *
 * A runtime is opened by the first client that needs it and released once no client is left and no
 * run is going: a run keeps working after the last client leaves, which the catalog shows as
 * `runtimeState: "streaming"` with `attachedClients: 0`. One file is never opened twice, because Pi
 * does not lock session files and a second runtime on one file would overwrite the first one's leaf.
 *
 * The registry reports `idle`, `streaming`, `compacting`, and `closing`. It never reports `starting`:
 * while a runtime opens there is no client count or state to describe yet.
 */
export class SessionRegistry {
    #closed = false;
    readonly #logger: Logger;
    readonly #open: (options: OpenSessionRuntimeOptions) => Promise<SessionRuntime>;
    readonly #opening = new Map<SessionId, Promise<null | Slot>>();
    readonly #options: SessionRegistryOptions;
    readonly #slots = new Map<SessionId, Slot>();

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
     * The source file is read through a manager of its own, never through a live runtime: reading
     * the file is what a branch copies, and `createBranchedSession` moves the manager it is called
     * on to the new file, which would steal the running session. A run that is still streaming is
     * copied as far as it has written, which is what Pi's own fork does.
     *
     * What the UI calls fork and clone are the same operation with a different target entry, so the
     * request names a position rather than an action. A branch is only useful while it holds a
     * conversation: Pi writes a session file with the first user message, so a branch that ends
     * before it would produce an id no client could open, and those requests are rejected.
     */
    async branch(id: SessionId, request: SessionBranchRequest): Promise<SessionBranchOutcome> {
        this.#assertUsable();
        const manager = this.#openFile(id);
        if (manager === null) {
            return { kind: "not-found" };
        }

        const selectedId = request.entryId ?? manager.getLeafId();
        if (selectedId === null) {
            return { kind: "empty" };
        }

        let selectedText: null | string = null;
        let targetId: null | string;
        if (request.entryId === undefined || request.position === "at") {
            // A request without an entry duplicates the active branch at the leaf the server reads
            // now; a client's copy of the leaf can lag a background run, so it never sends one.
            if (manager.getEntry(selectedId) === undefined) {
                return { kind: "invalid", message: "The session has no such entry." };
            }
            targetId = selectedId;
        } else {
            const entry = manager.getEntry(selectedId);
            if (entry === undefined) {
                return { kind: "invalid", message: "The session has no such entry." };
            }
            if (entry.type !== "message" || entry.message.role !== "user") {
                return { kind: "invalid", message: "A branch before an entry needs a user message." };
            }
            // The branch ends before the message, so the client can put its text back in the editor.
            targetId = entry.parentId;
            selectedText = userMessageText(entry.message.content);
        }
        if (targetId === null || !holdsConversation(manager, targetId)) {
            return { kind: "empty" };
        }

        const path = manager.createBranchedSession(targetId);
        if (path === undefined) {
            throw new Error(`The session manager did not persist the branch of ${id}.`);
        }
        const sessionId = manager.getSessionId();
        // The client opens this session right after the answer, so its location must resolve now;
        // the catalog's next scan builds the row itself.
        await this.#options.rememberFile(sessionId, path);
        return { kind: "created", response: { selectedText, sessionId } };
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
        await Promise.allSettled([...this.#opening.values()]);
        // An open that was already in flight can register while the first pass runs, so drain.
        while (this.#slots.size > 0) {
            await Promise.all([...this.#slots.values()].map((slot) => this.#close(slot)));
        }
    }

    /** Runtime behind `id`, or `undefined` when no client holds it. */
    runtimeOf(id: SessionId): SessionRuntime | undefined {
        const slot = this.#slots.get(id);
        return slot === undefined || slot.closing !== null ? undefined : slot.runtime;
    }

    #assertUsable(): void {
        if (this.#closed) {
            throw new Error("The session registry has been released.");
        }
    }

    #attachment(slot: Slot): SessionAttachment {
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

    #close(slot: Slot): Promise<void> {
        if (slot.closing !== null) {
            return slot.closing;
        }
        const closing = this.#dispose(slot);
        slot.closing = closing;
        return closing;
    }

    #detach(slot: Slot): void {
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

    async #dispose(slot: Slot): Promise<void> {
        this.#options.publishFacts(slot.id, { attachedClients: 0, runtimeState: "closing" });
        try {
            await slot.runtime.dispose();
        } catch (error) {
            this.#logger.error({ err: error, sessionId: slot.id }, "failed to release a session runtime");
        } finally {
            slot.unsubscribe();
            if (this.#slots.get(slot.id) === slot) {
                this.#slots.delete(slot.id);
            }
            this.#options.publishFacts(slot.id, { attachedClients: 0, runtimeState: "idle" });
            this.#logger.debug({ sessionId: slot.id }, "session runtime released");
        }
    }

    #onRuntimeEvent(slot: Slot, event: SessionRuntimeEvent): void {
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

    async #openFromDisk(id: SessionId): Promise<null | Slot> {
        const manager = this.#openFile(id);
        if (manager === null) {
            return null;
        }
        return await this.#start(manager);
    }

    #publish(slot: Slot): void {
        this.#options.publishFacts(slot.id, {
            attachedClients: slot.clients,
            runtimeState: slot.runtimeState,
        });
    }

    #publishState(slot: Slot, state: SessionState): void {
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
    #rekey(slot: Slot, nextId: SessionId): void {
        const previousId = slot.id;
        if (previousId === nextId) {
            return;
        }
        this.#slots.delete(previousId);
        slot.id = nextId;
        this.#slots.set(nextId, slot);
        this.#options.publishFacts(previousId, { attachedClients: 0, runtimeState: "idle" });
        slot.runtimeState = runtimeStateOf(slot.runtime.state());
        this.#publish(slot);
        this.#logger.debug({ from: previousId, to: nextId }, "session runtime moved to another session");
    }

    #releaseIfUnattached(slot: Slot): void {
        if (slot.clients > 0 || slot.closing !== null) {
            return;
        }
        void this.#close(slot);
    }

    /** Find the open runtime of `id`, opening its file once when nobody holds it. */
    async #resolve(id: SessionId): Promise<null | Slot> {
        const existing = this.#slots.get(id);
        if (existing !== undefined) {
            if (existing.closing === null) {
                return existing;
            }
            // A runtime that is disposing cannot take a client; wait until its file is free again.
            await existing.closing;
        }
        const opening = this.#opening.get(id);
        if (opening !== undefined) {
            return await opening;
        }
        const started = this.#openFromDisk(id);
        this.#opening.set(id, started);
        try {
            return await started;
        } finally {
            this.#opening.delete(id);
        }
    }

    async #start(manager: SessionManager): Promise<Slot> {
        // The hooks need the slot, which exists only after `open` returns; an extension can already
        // call them while it binds.
        const pending: { slot: null | Slot } = { slot: null };
        const runtime = await this.#open({
            agentDir: this.#options.agentDir,
            cwd: manager.getCwd(),
            hooks: {
                extensionError: (error) =>
                    this.#logger.warn(
                        { err: error.error, event: error.event, extensionPath: error.extensionPath },
                        "extension failed",
                    ),
                listenerError: (error) => this.#logger.warn({ err: error }, "session listener failed"),
                shutdownRequested: () => {
                    if (pending.slot === null) {
                        // A `session_start` handler runs before this slot exists, so there is nothing
                        // held yet that a release could free.
                        this.#logger.warn("a session asked to shut down while it was still opening");
                        return;
                    }
                    // Release only this runtime: the server hosts many sessions and keeps serving.
                    void this.#close(pending.slot);
                },
                switchRequest: async (path, options) => {
                    if (pending.slot === null) {
                        this.#logger.warn({ path }, "refused a switch while the session was still opening");
                        return { cancelled: true };
                    }
                    return await this.#switchFile(pending.slot, path, options);
                },
            },
            manager,
        });
        if (this.#closed) {
            // A handshake that raced the shutdown has no owner left to release it.
            await runtime.dispose();
            throw new Error("The session registry has been released.");
        }
        const slot: Slot = {
            clients: 0,
            closing: null,
            id: runtime.sessionId,
            runtime,
            // The subscription starts after `open` returns, so a flush that ran while the extensions
            // bound never reached the registry; read the state once instead of assuming idle.
            runtimeState: runtimeStateOf(runtime.state()),
            unsubscribe: () => {},
        };
        pending.slot = slot;
        this.#slots.set(slot.id, slot);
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
        slot: Slot,
        path: string,
        options?: Parameters<SessionSwitchHandler>[1],
    ): Promise<{ cancelled: boolean }> {
        const target = resolve(path);
        for (const other of this.#slots.values()) {
            if (other === slot) {
                continue;
            }
            const file = other.runtime.session.sessionFile;
            if (file !== undefined && resolve(file) === target) {
                this.#logger.warn({ from: slot.id, target }, "refused to switch to a session another runtime holds");
                return { cancelled: true };
            }
        }
        return await slot.runtime.switchSession(path, options);
    }
}

/** True when the path ending at `leafId` holds a user or assistant message, which is what makes Pi write a file. */
function holdsConversation(manager: SessionManager, leafId: string): boolean {
    return manager
        .getBranch(leafId)
        .some(
            (entry) =>
                entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant"),
        );
}

/** Runtime state a session row shows, derived from the state of its runtime. */
function runtimeStateOf(state: SessionState): SessionRuntimeState {
    if (state.isCompacting) {
        return "compacting";
    }
    return state.isStreaming ? "streaming" : "idle";
}

/** Text Pi reports for a user message; image blocks carry none. */
function userMessageText(content: UserMessage["content"]): string {
    if (typeof content === "string") {
        return content;
    }
    return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}
