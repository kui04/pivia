import type { SessionState } from "@pivia/protocol";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { SessionRuntimeFacts } from "../workspace/wire/index.ts";
import type { OpenSessionRuntimeOptions, SessionRuntime, SessionRuntimeEvent } from "./runtime.ts";

import { createLogger } from "../logger.ts";
import { createSessionFixture } from "../testing/session.ts";
import { SessionRegistry } from "./registry.ts";

const SILENT_LOGGER = createLogger({ level: "silent" });

const dirs: string[] = [];

interface FakeRuntime {
    dispose(): Promise<void>;
    disposeCount: number;
    emit(event: SessionRuntimeEvent): void;
    finishDispose(): void;
    isIdle: boolean;
    readonly options: OpenSessionRuntimeOptions;
    session: { readonly sessionFile: string | undefined };
    sessionId: string;
    state(): SessionState;
    subscribe(listener: (event: SessionRuntimeEvent) => void): () => void;
    switchedTo: string | undefined;
    switchSession(path: string): Promise<{ cancelled: boolean }>;
}

interface Harness {
    readonly facts: Array<{ facts: SessionRuntimeFacts; id: string }>;
    readonly registry: SessionRegistry;
    readonly runtimes: FakeRuntime[];
}

/** A runtime that the test drives directly instead of running a real Pi session. */
function createFakeRuntime(options: OpenSessionRuntimeOptions): FakeRuntime {
    const listeners = new Set<(event: SessionRuntimeEvent) => void>();
    let finishDispose = false;
    let settleDispose: (() => void) | undefined;
    const runtime: FakeRuntime = {
        dispose: () => {
            runtime.disposeCount += 1;
            if (finishDispose) {
                return Promise.resolve();
            }
            return new Promise<void>((resolve) => {
                settleDispose = resolve;
            });
        },
        disposeCount: 0,
        emit: (event) => {
            for (const listener of listeners) {
                listener(event);
            }
        },
        finishDispose: () => {
            finishDispose = true;
            settleDispose?.();
            settleDispose = undefined;
        },
        isIdle: true,
        options,
        session: { sessionFile: options.manager.getSessionFile() },
        sessionId: options.manager.getSessionId(),
        state: () => fakeState(),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        switchedTo: undefined,
        switchSession: (path) => {
            runtime.switchedTo = path;
            return Promise.resolve({ cancelled: false });
        },
    };
    return runtime;
}

function createHarness(locate: (id: string) => string | undefined = () => undefined): Harness {
    const facts: Array<{ facts: SessionRuntimeFacts; id: string }> = [];
    const runtimes: FakeRuntime[] = [];
    const registry = new SessionRegistry({
        agentDir: join(makeDir(), "agent"),
        locate,
        logger: SILENT_LOGGER,
        openRuntime: (options) => {
            const runtime = createFakeRuntime(options);
            runtimes.push(runtime);
            return Promise.resolve(runtime as unknown as SessionRuntime);
        },
        publishFacts: (id, published) => {
            facts.push({ facts: published, id });
        },
        rememberFile: () => Promise.resolve(),
        sessionDir: makeDir(),
    });
    return { facts, registry, runtimes };
}

function fakeState(overrides: Partial<SessionState> = {}): SessionState {
    return {
        autoCompactionEnabled: true,
        contextUsage: null,
        followUpMessages: [],
        followUpMode: "one-at-a-time",
        isCompacting: false,
        isStreaming: false,
        model: null,
        steeringMessages: [],
        steeringMode: "one-at-a-time",
        thinkingLevel: "off",
        ...overrides,
    };
}

/** Harness whose catalog knows one real session file. */
function harnessWithFixture(): { fixture: ReturnType<typeof createSessionFixture>; harness: Harness } {
    const fixture = createSessionFixture();
    return { fixture, harness: createHarness((id) => (id === fixture.id ? fixture.path : undefined)) };
}

/** One published fact pair, so a test can read the newest. */
function lastFacts(harness: Harness): SessionRuntimeFacts | undefined {
    return harness.facts.at(-1)?.facts;
}

function makeDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "pivia-registry-test-"));
    dirs.push(dir);
    return dir;
}

/** Let queued microtasks and timers run, so a disposal that was awaiting has finished. */
async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

afterAll(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe("SessionRegistry", () => {
    it("creates a session and reports its one client", async () => {
        const harness = createHarness();

        const attachment = await harness.registry.create("/repo");
        const [runtime] = harness.runtimes;

        expect(harness.runtimes).toHaveLength(1);
        expect(runtime).toBeDefined();
        expect(attachment.runtime).toBe(runtime);
        expect(harness.registry.runtimeOf(runtime?.sessionId ?? "")).toBe(runtime);
        expect(harness.facts).toEqual([
            { facts: { attachedClients: 1, runtimeState: "idle" }, id: runtime?.sessionId },
        ]);
    });

    it("opens one runtime for two clients and counts them", async () => {
        const { fixture, harness } = harnessWithFixture();

        const first = await harness.registry.attach(fixture.id);
        const second = await harness.registry.attach(fixture.id);

        expect(harness.runtimes).toHaveLength(1);
        expect(harness.facts.map((entry) => entry.facts.attachedClients)).toEqual([1, 2]);

        first?.detach();
        expect(lastFacts(harness)?.attachedClients).toBe(1);
        expect(second).not.toBeNull();
    });

    it("releases an idle runtime after the last client leaves", async () => {
        const { fixture, harness } = harnessWithFixture();
        const attachment = await harness.registry.attach(fixture.id);

        attachment?.detach();

        expect(lastFacts(harness)).toEqual({ attachedClients: 0, runtimeState: "closing" });
        expect(harness.registry.runtimeOf(fixture.id)).toBeUndefined();

        harness.runtimes[0]?.finishDispose();
        await settle();

        expect(harness.runtimes[0]?.disposeCount).toBe(1);
        expect(lastFacts(harness)).toEqual({ attachedClients: 0, runtimeState: "idle" });
    });

    it("keeps a run going and releases it once it settles", async () => {
        const { fixture, harness } = harnessWithFixture();
        const attachment = await harness.registry.attach(fixture.id);
        const [runtime] = harness.runtimes;
        runtime?.emit({ state: fakeState({ isStreaming: true }), type: "state" });
        if (runtime !== undefined) {
            runtime.isIdle = false;
        }

        attachment?.detach();

        expect(lastFacts(harness)).toEqual({ attachedClients: 0, runtimeState: "streaming" });
        expect(runtime?.disposeCount).toBe(0);

        runtime?.emit({ event: { aborted: false, type: "agent_settled" }, type: "agent" });

        expect(runtime?.disposeCount).toBe(1);
        expect(lastFacts(harness)).toEqual({ attachedClients: 0, runtimeState: "closing" });
    });

    it("reports no session for an id that no file holds", async () => {
        const harness = createHarness();

        await expect(harness.registry.attach("missing")).resolves.toBeNull();

        expect(harness.facts).toEqual([]);
        expect(harness.runtimes).toEqual([]);
    });

    it("refuses a file that no longer holds the requested id", async () => {
        const fixture = createSessionFixture();
        const harness = createHarness(() => fixture.path);

        await expect(harness.registry.attach("another-id")).resolves.toBeNull();

        expect(harness.runtimes).toEqual([]);
    });

    it("waits for a release before it opens the same session again", async () => {
        const { fixture, harness } = harnessWithFixture();
        const first = await harness.registry.attach(fixture.id);
        first?.detach();

        const reattaching = harness.registry.attach(fixture.id);
        await settle();
        expect(harness.runtimes).toHaveLength(1);

        harness.runtimes[0]?.finishDispose();
        const second = await reattaching;

        expect(second).not.toBeNull();
        expect(harness.runtimes).toHaveLength(2);
    });

    it("reports a run in the row it publishes", async () => {
        const { fixture, harness } = harnessWithFixture();
        await harness.registry.attach(fixture.id);
        const [runtime] = harness.runtimes;

        runtime?.emit({ state: fakeState({ isStreaming: true }), type: "state" });
        expect(lastFacts(harness)).toEqual({ attachedClients: 1, runtimeState: "streaming" });

        runtime?.emit({ state: fakeState({ isCompacting: true, isStreaming: true }), type: "state" });
        expect(lastFacts(harness)).toEqual({ attachedClients: 1, runtimeState: "compacting" });

        const published = harness.facts.length;
        runtime?.emit({ state: fakeState({ isCompacting: true, isStreaming: true }), type: "state" });
        expect(harness.facts).toHaveLength(published);
    });

    it("registers the runtime under the session an extension replaced it with", async () => {
        const { fixture, harness } = harnessWithFixture();
        await harness.registry.attach(fixture.id);
        const [runtime] = harness.runtimes;
        const nextId = "next-session";

        runtime?.emit({ sessionId: nextId, type: "replaced" });

        expect(harness.registry.runtimeOf(nextId)).toBe(runtime);
        expect(harness.registry.runtimeOf(fixture.id)).toBeUndefined();
        expect(harness.facts).toContainEqual({
            facts: { attachedClients: 0, runtimeState: "idle" },
            id: fixture.id,
        });
        expect(lastFacts(harness)).toEqual({ attachedClients: 1, runtimeState: "idle" });
    });

    it("releases every runtime and refuses clients afterwards", async () => {
        const { fixture, harness } = harnessWithFixture();
        await harness.registry.attach(fixture.id);

        const closing = harness.registry.disposeAll();
        await settle();
        harness.runtimes[0]?.finishDispose();
        await closing;

        expect(harness.runtimes[0]?.disposeCount).toBe(1);
        await expect(harness.registry.create("/repo")).rejects.toThrow("released");
        await expect(harness.registry.attach(fixture.id)).rejects.toThrow("released");
    });

    it("releases once even when the handle is detached twice", async () => {
        const { fixture, harness } = harnessWithFixture();
        const attachment = await harness.registry.attach(fixture.id);

        attachment?.detach();
        attachment?.detach();

        expect(harness.runtimes[0]?.disposeCount).toBe(1);
        expect(harness.facts.filter((entry) => entry.facts.runtimeState === "closing")).toHaveLength(1);
    });

    it("switches its runtime to a session file no other runtime holds", async () => {
        const first = createSessionFixture();
        const second = createSessionFixture();
        const harness = createHarness((id) => {
            if (id === first.id) {
                return first.path;
            }
            return id === second.id ? second.path : undefined;
        });
        await harness.registry.attach(first.id);
        const [runtime] = harness.runtimes;

        const result = await runtime?.options.hooks?.switchRequest?.(second.path);

        expect(result).toEqual({ cancelled: false });
        expect(runtime?.switchedTo).toBe(second.path);
    });

    it("refuses a switch to a session another runtime writes", async () => {
        const first = createSessionFixture();
        const second = createSessionFixture();
        const harness = createHarness((id) => {
            if (id === first.id) {
                return first.path;
            }
            return id === second.id ? second.path : undefined;
        });
        await harness.registry.attach(first.id);
        await harness.registry.attach(second.id);
        const [owner] = harness.runtimes;

        const result = await owner?.options.hooks?.switchRequest?.(second.path);

        expect(result).toEqual({ cancelled: true });
        expect(owner?.switchedTo).toBeUndefined();
    });

    it("releases only the runtime an extension asks to shut down", async () => {
        const first = createSessionFixture();
        const second = createSessionFixture();
        const harness = createHarness((id) => {
            if (id === first.id) {
                return first.path;
            }
            return id === second.id ? second.path : undefined;
        });
        await harness.registry.attach(first.id);
        await harness.registry.attach(second.id);
        const [closing, other] = harness.runtimes;

        closing?.options.hooks?.shutdownRequested?.();
        closing?.finishDispose();
        await settle();

        expect(closing?.disposeCount).toBe(1);
        expect(harness.registry.runtimeOf(first.id)).toBeUndefined();
        expect(harness.registry.runtimeOf(second.id)).toBe(other);
        expect(other?.disposeCount).toBe(0);
    });

    it("deduplicates concurrent re-attaches waiting on a closing runtime", async () => {
        const { fixture, harness } = harnessWithFixture();
        const initial = await harness.registry.attach(fixture.id);
        initial?.detach();

        const firstReattach = harness.registry.attach(fixture.id);
        const secondReattach = harness.registry.attach(fixture.id);
        await settle();
        expect(harness.runtimes).toHaveLength(1);

        harness.runtimes[0]?.finishDispose();
        const [first, second] = await Promise.all([firstReattach, secondReattach]);

        expect(harness.runtimes).toHaveLength(2);
        expect(first?.runtime).toBe(harness.runtimes[1]);
        expect(second?.runtime).toBe(harness.runtimes[1]);
        expect(lastFacts(harness)?.attachedClients).toBe(2);
    });

    it("waits for an opening runtime during disposeAll and disposes it without leaking", async () => {
        const fixture = createSessionFixture();
        let resolveOpen: ((runtime: SessionRuntime) => void) | undefined;
        let createdRuntime: FakeRuntime | undefined;
        const registry = new SessionRegistry({
            agentDir: join(makeDir(), "agent"),
            locate: (id) => (id === fixture.id ? fixture.path : undefined),
            logger: SILENT_LOGGER,
            openRuntime: async (options) => {
                return await new Promise<SessionRuntime>((resolve) => {
                    resolveOpen = (runtime) => resolve(runtime);
                    createdRuntime = createFakeRuntime(options);
                });
            },
            publishFacts: () => {},
            rememberFile: () => Promise.resolve(),
            sessionDir: makeDir(),
        });

        const attaching = registry.attach(fixture.id);
        await settle();
        const closing = registry.disposeAll();
        if (createdRuntime === undefined) {
            throw new Error("Expected openRuntime to have started.");
        }
        createdRuntime.finishDispose();
        resolveOpen?.(createdRuntime as unknown as SessionRuntime);

        await expect(attaching).rejects.toThrow("released");
        await closing;
        expect(createdRuntime.disposeCount).toBe(1);
        expect(registry.runtimeOf(fixture.id)).toBeUndefined();
    });
});
