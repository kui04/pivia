import type {
    SessionConfig,
    SessionId,
    SessionSnapshot,
    SessionState,
    SessionTranscript,
    SessionTranscriptQuery,
    WsErrorCode,
    WsRequestId,
} from "@pivia/protocol";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WsChannelContext } from "../ws/route.ts";
import type { SessionAttachment, SessionRegistry } from "./registry.ts";
import type { SessionRuntime, SessionRuntimeEvent } from "./runtime/index.ts";

import { createLogger } from "../logger.ts";
import { DEFAULT_QUEUE_FRAME_MS } from "../ws/queue.ts";
import { attachSessionChannel, type SessionOutboundMessage, toSessionStreamMessage } from "./ws.ts";

const SILENT_LOGGER = createLogger({ level: "silent" });
const SESSION_ID = "session-1";

interface FakeRuntimeHandle {
    emit: (event: SessionRuntimeEvent) => void;
    queries: SessionTranscriptQuery[];
    respondResult: boolean;
    responses: unknown[];
    runtime: SessionRuntime;
    setSessionId: (nextId: SessionId) => void;
    subscriberCount: () => number;
}

function createFakeContext(): {
    context: WsChannelContext<SessionOutboundMessage>;
    errors: Array<{ code: WsErrorCode; message: string; requestId?: WsRequestId }>;
    sent: SessionOutboundMessage[];
    setOpen: (open: boolean) => void;
} {
    let open = true;
    const sent: SessionOutboundMessage[] = [];
    const errors: Array<{ code: WsErrorCode; message: string; requestId?: WsRequestId }> = [];
    const context: WsChannelContext<SessionOutboundMessage> = {
        get isOpen() {
            return open;
        },
        logger: SILENT_LOGGER,
        send(message) {
            sent.push(message);
        },
        sendError(code, message, requestId) {
            errors.push({ code, message, ...(requestId === undefined ? {} : { requestId }) });
        },
        get writable() {
            return true;
        },
    };
    return {
        context,
        errors,
        sent,
        setOpen: (nextOpen) => {
            open = nextOpen;
        },
    };
}

function createFakeRuntime(initialId = SESSION_ID): FakeRuntimeHandle {
    let currentId = initialId;
    const listeners = new Set<(event: SessionRuntimeEvent) => void>();
    const queries: SessionTranscriptQuery[] = [];
    const responses: unknown[] = [];
    const handle: FakeRuntimeHandle = {
        emit: (event) => {
            for (const listener of [...listeners]) {
                listener(event);
            }
        },
        queries,
        respondResult: true,
        responses,
        runtime: {
            config: () => fakeConfig(),
            liveMessage: null,
            session: {
                setSessionName: vi.fn(),
            },
            get sessionId() {
                return currentId;
            },
            state: () => fakeState(),
            subscribe: (listener: (event: SessionRuntimeEvent) => void) => {
                listeners.add(listener);
                return () => {
                    listeners.delete(listener);
                };
            },
            transcript: (query: SessionTranscriptQuery) => {
                queries.push(query);
                return fakeTranscript(query);
            },
            ui: {
                pendingDialogs: () => [],
                respond: (response: unknown) => {
                    responses.push(response);
                    return handle.respondResult;
                },
                state: () => ({ statuses: [], title: null, widgets: [] }),
            },
        } as unknown as SessionRuntime,
        setSessionId: (nextId) => {
            currentId = nextId;
        },
        subscriberCount: () => listeners.size,
    };
    return handle;
}

function fakeConfig(): SessionConfig {
    return { models: [], skills: [], slashCommands: [] };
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

function fakeTranscript(query: SessionTranscriptQuery = {}): SessionTranscript {
    return {
        entries: { data: [], mode: "inline" },
        entriesVersion: "3:1.7.0",
        leafId: null,
        mode: query.since === undefined ? "full" : "appended",
    };
}

function snapshotOf(sessionId = SESSION_ID): SessionSnapshot {
    return {
        config: fakeConfig(),
        liveMessage: null,
        pendingUiRequests: [],
        sessionId,
        state: fakeState(),
        transcript: fakeTranscript(),
        ui: { statuses: [], title: null, widgets: [] },
    };
}

describe("toSessionStreamMessage", () => {
    it("maps the transcript, the state, and the extension lane", () => {
        const transcript = fakeTranscript();
        const state = fakeState({ isStreaming: true });
        const request = {
            id: "ui-1",
            message: "saved",
            method: "notify" as const,
            type: "extension_ui_request" as const,
        };

        expect(toSessionStreamMessage(SESSION_ID, { transcript, type: "transcript" })).toEqual({
            sessionId: SESSION_ID,
            transcript,
            type: "session:transcript",
        });
        expect(toSessionStreamMessage(SESSION_ID, { state, type: "state" })).toEqual({
            sessionId: SESSION_ID,
            state,
            type: "session:state",
        });
        expect(toSessionStreamMessage(SESSION_ID, { request, type: "ui-request" })).toEqual({
            request,
            sessionId: SESSION_ID,
            type: "session:ui-request",
        });
        expect(toSessionStreamMessage(SESSION_ID, { id: "ui-1", type: "ui-resolved" })).toEqual({
            id: "ui-1",
            sessionId: SESSION_ID,
            type: "session:ui-resolved",
        });
        expect(toSessionStreamMessage(SESSION_ID, { sessionId: "next", type: "replaced" })).toEqual({
            nextSessionId: "next",
            sessionId: SESSION_ID,
            type: "session:replaced",
        });
    });

    it("reports an extension failure without its stack", () => {
        const event: SessionRuntimeEvent = {
            error: { error: "boom", event: "tool_call", extensionPath: "/repo/ext.ts" },
            type: "extension-error",
        };

        expect(toSessionStreamMessage(SESSION_ID, event)).toEqual({
            error: { error: "boom", event: "tool_call", extensionPath: "/repo/ext.ts" },
            sessionId: SESSION_ID,
            type: "session:extension-error",
        });
    });

    it("turns a release into a session:closed message", () => {
        expect(toSessionStreamMessage(SESSION_ID, { type: "closed" })).toEqual({
            message: "The session was closed.",
            sessionId: SESSION_ID,
            type: "session:closed",
        });
    });

    it("delegates agent events to the wire event projector", () => {
        const start = {
            message: { content: "hi", role: "user" as const, timestamp: 0 },
            type: "message_start" as const,
        };

        expect(toSessionStreamMessage(SESSION_ID, { event: start, type: "agent" })).toEqual({
            event: start,
            sessionId: SESSION_ID,
            type: "session:event",
        });
        expect(
            toSessionStreamMessage(SESSION_ID, {
                event: { level: "high", type: "thinking_level_changed" },
                type: "agent",
            }),
        ).toBeNull();
    });
});

describe("attachSessionChannel", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("handles attach, duplicate attach, missing session, and detach", async () => {
        const fakeRuntime = createFakeRuntime();
        let detachCount = 0;
        let resolveAttach: ((attachment: null | SessionAttachment) => void) | undefined;
        const registry = {
            attach: vi.fn(
                (id: SessionId) =>
                    new Promise<null | SessionAttachment>((resolve) => {
                        if (id === "missing") {
                            resolve(null);
                            return;
                        }
                        resolveAttach = resolve;
                    }),
            ),
            create: vi.fn(),
        } as unknown as SessionRegistry;

        const { context, errors, sent } = createFakeContext();
        const channel = attachSessionChannel(context, registry);

        channel.handlers["session:attach"]({ requestId: "r-missing", sessionId: "missing", type: "session:attach" });
        await Promise.resolve();
        expect(errors).toContainEqual({ code: "not_found", message: "Session not found.", requestId: "r-missing" });

        channel.handlers["session:attach"]({
            entriesVersion: "3:1.7.0",
            requestId: "r-1",
            sessionId: SESSION_ID,
            since: "e1",
            type: "session:attach",
        });
        channel.handlers["session:attach"]({ requestId: "r-dup", sessionId: SESSION_ID, type: "session:attach" });
        expect(errors).toContainEqual({
            code: "already_attached",
            message: "The session is already attached.",
            requestId: "r-dup",
        });

        resolveAttach?.({
            detach: () => {
                detachCount += 1;
            },
            runtime: fakeRuntime.runtime,
        });
        await Promise.resolve();

        expect(fakeRuntime.queries).toEqual([{ entriesVersion: "3:1.7.0", since: "e1" }]);
        expect(sent).toContainEqual({
            requestId: "r-1",
            snapshot: { ...snapshotOf(), transcript: fakeTranscript({ entriesVersion: "3:1.7.0", since: "e1" }) },
            type: "session:attached",
        });

        channel.handlers["session:detach"]({ requestId: "r-det", sessionId: SESSION_ID, type: "session:detach" });
        expect(detachCount).toBe(1);
        expect(fakeRuntime.subscriberCount()).toBe(0);
        expect(sent).toContainEqual({ requestId: "r-det", sessionId: SESSION_ID, type: "session:detached" });

        channel.handlers["session:detach"]({ requestId: "r-det-2", sessionId: SESSION_ID, type: "session:detach" });
        expect(errors).toContainEqual({
            code: "not_attached",
            message: "The session is not attached.",
            requestId: "r-det-2",
        });

        channel.dispose();
    });

    it("detaches immediately if the socket closes while opening an attachment", async () => {
        const fakeRuntime = createFakeRuntime();
        let detachCount = 0;
        let resolveAttach: ((attachment: null | SessionAttachment) => void) | undefined;
        const registry = {
            attach: vi.fn(
                () =>
                    new Promise<null | SessionAttachment>((resolve) => {
                        resolveAttach = resolve;
                    }),
            ),
            create: vi.fn(),
        } as unknown as SessionRegistry;

        const { context, sent, setOpen } = createFakeContext();
        const channel = attachSessionChannel(context, registry);

        channel.handlers["session:attach"]({ requestId: "r-1", sessionId: SESSION_ID, type: "session:attach" });
        setOpen(false);
        resolveAttach?.({
            detach: () => {
                detachCount += 1;
            },
            runtime: fakeRuntime.runtime,
        });
        await Promise.resolve();

        expect(detachCount).toBe(1);
        expect(sent).toEqual([]);
        channel.dispose();
    });

    it("re-keys the slot on replaced and flushes before releasing on closed", async () => {
        const fakeRuntime = createFakeRuntime();
        let detachCount = 0;
        const registry = {
            attach: vi.fn().mockResolvedValue({
                detach: () => {
                    detachCount += 1;
                },
                runtime: fakeRuntime.runtime,
            }),
            create: vi.fn(),
        } as unknown as SessionRegistry;

        const { context, errors, sent } = createFakeContext();
        const channel = attachSessionChannel(context, registry);
        channel.handlers["session:attach"]({ requestId: "r-1", sessionId: SESSION_ID, type: "session:attach" });
        await Promise.resolve();

        fakeRuntime.setSessionId("session-2");
        fakeRuntime.emit({ sessionId: "session-2", type: "replaced" });
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(sent).toContainEqual({ nextSessionId: "session-2", sessionId: SESSION_ID, type: "session:replaced" });
        expect(sent).toContainEqual({
            sessionId: "session-2",
            snapshot: snapshotOf("session-2"),
            type: "session:snapshot",
        });

        // Old id is no longer attached, while the new id answers commands.
        channel.handlers["session:command"]({
            command: { name: "old", type: "set_session_name" },
            requestId: "cmd-old",
            sessionId: SESSION_ID,
            type: "session:command",
        });
        expect(errors).toContainEqual({
            code: "not_attached",
            message: "The session is not attached.",
            requestId: "cmd-old",
        });

        fakeRuntime.emit({ type: "closed" });
        expect(detachCount).toBe(1);
        expect(fakeRuntime.subscriberCount()).toBe(0);
        expect(sent).toContainEqual({
            message: "The session was closed.",
            sessionId: "session-2",
            type: "session:closed",
        });

        channel.dispose();
    });

    it("routes create, commands, and ui responses and rejects unknown ids", async () => {
        const fakeRuntime = createFakeRuntime();
        let detachCount = 0;
        const registry = {
            attach: vi.fn(),
            create: vi.fn().mockResolvedValue({
                detach: () => {
                    detachCount += 1;
                },
                runtime: fakeRuntime.runtime,
            }),
        } as unknown as SessionRegistry;

        const { context, errors, sent } = createFakeContext();
        const channel = attachSessionChannel(context, registry);

        channel.handlers["session:create"]({ cwd: "/repo", requestId: "c-1", type: "session:create" });
        await Promise.resolve();
        expect(sent).toContainEqual({ requestId: "c-1", snapshot: snapshotOf(), type: "session:created" });

        channel.handlers["session:command"]({
            command: { name: "work", type: "set_session_name" },
            requestId: "cmd-1",
            sessionId: SESSION_ID,
            type: "session:command",
        });
        await Promise.resolve();
        expect(sent).toContainEqual({
            requestId: "cmd-1",
            result: { type: "set_session_name" },
            sessionId: SESSION_ID,
            type: "session:command-result",
        });

        fakeRuntime.respondResult = false;
        channel.handlers["session:ui-response"]({
            requestId: "ui-miss",
            response: { id: "d1", type: "extension_ui_response", value: "x" },
            sessionId: SESSION_ID,
            type: "session:ui-response",
        });
        expect(errors).toContainEqual({
            code: "rejected",
            message: "The dialog is not waiting for an answer.",
            requestId: "ui-miss",
        });

        fakeRuntime.respondResult = true;
        channel.handlers["session:ui-response"]({
            requestId: "ui-ok",
            response: { id: "d1", type: "extension_ui_response", value: "x" },
            sessionId: SESSION_ID,
            type: "session:ui-response",
        });
        expect(sent).toContainEqual({
            requestId: "ui-ok",
            sessionId: SESSION_ID,
            type: "session:ui-response-result",
        });

        channel.dispose();
        channel.dispose();
        expect(detachCount).toBe(1);
    });
});
