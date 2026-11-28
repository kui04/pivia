import { describe, expect, it } from "vitest";

import {
    commandIdOf,
    EMPTY_SESSION_UI_STATE,
    parseCloseSessionResponse,
    parseCreateSessionResponse,
    parseEntriesVersion,
    parseExtensionDialogRequest,
    parseExtensionUiResponse,
    parseRpcExtensionUiRequest,
    parseSessionDetailResponse,
    parseSessionId,
    parseSessionListResponse,
    parseSessionPrefixAnchor,
    parseSessionRpcCommand,
    parseSessionStateSnapshot,
    parseSessionSummary,
    parseSessionSummaryPatch,
    parseSessionUiChromeRequest,
    parseSessionUiState,
    parseSessionWsClientMessage,
    parseSessionWsHandshakeQuery,
    parseSessionWsServerMessage,
    parseSetEditorTextRequest,
} from "./index.ts";

describe("sessions codecs", () => {
    it("parseSessionId accepts safe SDK session ids and rejects path traversal or invalid edges", () => {
        expect(parseSessionId("session-1")).toBe("session-1");
        expect(parseSessionId("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
        expect(parseSessionId("a.b_c-d")).toBe("a.b_c-d");

        expect(parseSessionId(null)).toBeNull();
        expect(parseSessionId("")).toBeNull();
        expect(parseSessionId("..")).toBeNull();
        expect(parseSessionId("../escape")).toBeNull();
        expect(parseSessionId("a/b")).toBeNull();
        expect(parseSessionId("a\\b")).toBeNull();
        expect(parseSessionId("-leading")).toBeNull();
        expect(parseSessionId("trailing-")).toBeNull();
        expect(parseSessionId("%2e%2e")).toBeNull();
    });

    it("parseEntriesVersion validates composite version strings", () => {
        expect(parseEntriesVersion("3:1.5.2")).toBe("3:1.5.2");
        expect(parseEntriesVersion("3:unknown")).toBe("3:unknown");
        expect(parseEntriesVersion("")).toBeNull();
        expect(parseEntriesVersion("3:")).toBeNull();
        expect(parseEntriesVersion("abc:1.0")).toBeNull();
        expect(parseEntriesVersion(123)).toBeNull();
    });

    it("parseSessionPrefixAnchor parses complete valid query anchors and drops incomplete ones", () => {
        expect(
            parseSessionPrefixAnchor({
                afterCount: "4",
                afterEntryId: "entry-4",
                entriesVersion: "3:1.5.2",
            }),
        ).toEqual({
            afterCount: 4,
            afterEntryId: "entry-4",
            entriesVersion: "3:1.5.2",
        });

        expect(
            parseSessionPrefixAnchor({ afterCount: "0", afterEntryId: "e", entriesVersion: "3:1.5.2" }),
        ).toBeUndefined();
        expect(parseSessionPrefixAnchor({ afterCount: "2", afterEntryId: "e", entriesVersion: "bad" })).toBeUndefined();
        expect(parseSessionPrefixAnchor({ afterCount: "2", entriesVersion: "3:1.5.2" })).toBeUndefined();
        expect(parseSessionPrefixAnchor(null)).toBeUndefined();
    });

    it("parseSessionWsHandshakeQuery parses cursor and prefixAnchor and degrades malformed cursors", () => {
        expect(
            parseSessionWsHandshakeQuery({
                afterCount: "3",
                afterEntryId: "e3",
                afterSeq: "10",
                entriesVersion: "3:1.5.2",
                epoch: "rt-1",
            }),
        ).toEqual({
            cursor: { epoch: "rt-1", seq: 10 },
            hint: { afterCount: 3, afterEntryId: "e3", entriesVersion: "3:1.5.2" },
        });

        expect(parseSessionWsHandshakeQuery({ afterSeq: "nope", epoch: "rt-1" })).toEqual({});

        expect(
            parseSessionWsHandshakeQuery({ afterCount: "0", afterSeq: "2", entriesVersion: "bad", epoch: "rt-1" }),
        ).toEqual({
            cursor: { epoch: "rt-1", seq: 2 },
        });

        expect(parseSessionWsHandshakeQuery(undefined)).toEqual({});
    });

    it("parses valid RPC client frames, commands, and extension UI responses", () => {
        expect(commandIdOf({ command: { id: "cmd-1", type: "abort" }, type: "rpc:command" })).toBe("cmd-1");
        expect(commandIdOf({ response: { id: "req-1", type: "extension_ui_response" }, type: "rpc:ui_response" })).toBe(
            "req-1",
        );
        expect(commandIdOf("not-a-record")).toBeUndefined();

        expect(parseExtensionUiResponse({ confirmed: true, id: "req-1", type: "extension_ui_response" })).toEqual({
            confirmed: true,
            id: "req-1",
            type: "extension_ui_response",
        });
        expect(
            parseSessionRpcCommand({ id: "p1", message: "hello", streamingBehavior: "steer", type: "prompt" }),
        ).toEqual({
            id: "p1",
            message: "hello",
            streamingBehavior: "steer",
            type: "prompt",
        });

        expect(
            parseSessionWsClientMessage({
                command: { id: "p1", message: "hello", streamingBehavior: "steer", type: "prompt" },
                type: "rpc:command",
            }),
        ).toEqual({
            command: { id: "p1", message: "hello", streamingBehavior: "steer", type: "prompt" },
            type: "rpc:command",
        });

        expect(
            parseSessionWsClientMessage({
                response: { confirmed: true, id: "req-1", type: "extension_ui_response" },
                type: "rpc:ui_response",
            }),
        ).toEqual({
            response: { confirmed: true, id: "req-1", type: "extension_ui_response" },
            type: "rpc:ui_response",
        });

        expect(parseSessionRpcCommand({ level: "invalid", type: "set_thinking_level" })).toBeNull();
        expect(parseSessionWsClientMessage({ type: "unknown_command" })).toBeNull();
    });

    it("parses session HTTP responses and summary payloads", () => {
        const summary = {
            attachedClients: 0,
            createdAtMs: 1000,
            cwd: "/tmp/project",
            firstMessage: "hi",
            hasParent: false,
            id: "session-1",
            messageCount: 1,
            modifiedAtMs: 2000,
            name: null,
            runtimeState: "idle",
        };

        expect(parseCloseSessionResponse({ closed: true })).toEqual({ closed: true });
        expect(parseSessionSummary(summary)).toEqual(summary);
        const longFirstMessage = "x".repeat(2_000);
        expect(parseSessionSummary({ ...summary, firstMessage: longFirstMessage })?.firstMessage).toBe(
            longFirstMessage,
        );
        expect(parseSessionSummary({ ...summary, id: "../bad" })).toBeNull();
        expect(parseSessionSummaryPatch({ runtimeState: "idle" })).toEqual({ runtimeState: "idle" });
        expect(parseSessionSummaryPatch({ messageCount: -1 })).toBeNull();
        expect(parseSessionSummaryPatch({ attachedClients: 1.5 })).toBeNull();
        expect(parseSessionSummaryPatch({ modifiedAtMs: Number.NaN })).toBeNull();
        expect(parseSessionSummaryPatch({ name: 42 })).toBeNull();
        expect(parseSessionSummaryPatch({ firstMessage: 42 })).toBeNull();

        expect(
            parseSessionListResponse({
                cursor: { epoch: "epoch-1", seq: 0 },
                sessions: [summary],
                updatedAtMs: 5000,
            }),
        ).toEqual({
            cursor: { epoch: "epoch-1", seq: 0 },
            sessions: [summary],
            updatedAtMs: 5000,
        });
        expect(parseSessionListResponse({ sessions: [summary], updatedAtMs: 5000 })).toBeNull();
        expect(
            parseSessionListResponse({
                cursor: { epoch: "", seq: 0 },
                sessions: [summary],
                updatedAtMs: 5000,
            }),
        ).toBeNull();
        expect(
            parseSessionListResponse({
                cursor: { epoch: "epoch-1", seq: -1 },
                sessions: [summary],
                updatedAtMs: 5000,
            }),
        ).toBeNull();
        expect(parseCreateSessionResponse({ session: summary })).toEqual({ session: summary });
        expect(
            parseSessionDetailResponse({
                baseEntryCount: 0,
                entries: [{ id: "session-1", type: "session" }],
                entriesVersion: "3:1.5.2",
                session: summary,
            }),
        ).toEqual({
            baseEntryCount: 0,
            entries: [{ id: "session-1", type: "session" }],
            entriesVersion: "3:1.5.2",
            session: summary,
        });
        expect(
            parseSessionDetailResponse({
                baseEntryCount: 0,
                entries: [{ id: "session-1", type: "session" }],
                entriesVersion: null,
                session: summary,
            }),
        ).toEqual({
            baseEntryCount: 0,
            entries: [{ id: "session-1", type: "session" }],
            entriesVersion: null,
            session: summary,
        });
        expect(
            parseSessionDetailResponse({
                baseEntryCount: 0,
                entries: [],
                entriesVersion: "bad",
                session: summary,
            }),
        ).toBeNull();
    });

    it("parses session sync and rpc server messages and rejects malformed or unknown frames", () => {
        const stateSnapshot = {
            autoCompactionEnabled: true,
            contextUsage: null,
            cwd: "/tmp/project",
            followUpMessages: [],
            followUpMode: "all",
            isCompacting: false,
            isStreaming: false,
            messageCount: 0,
            model: {
                contextWindow: 200_000,
                id: "claude",
                name: "Claude",
                provider: "anthropic",
                reasoning: true,
            },
            name: null,
            routedModel: null,
            sessionId: "session-1",
            steeringMessages: [],
            steeringMode: "one-at-a-time",
            thinkingLevel: "medium",
        };

        expect(parseSessionStateSnapshot(stateSnapshot)).toEqual(stateSnapshot);
        expect(parseSessionStateSnapshot({ ...stateSnapshot, thinkingLevel: "bogus" })).toBeNull();

        expect(
            parseSessionWsServerMessage({
                cursor: { epoch: "rt-1", seq: 0 },
                snapshot: {
                    baseEntryCount: 0,
                    entries: { data: [], mode: "inline" },
                    entriesVersion: "3:1.5.2",
                    liveMessage: null,
                    pendingUiRequests: [],
                    state: stateSnapshot,
                    uiState: EMPTY_SESSION_UI_STATE,
                },
                type: "sync:snapshot",
            }),
        ).toMatchObject({ cursor: { epoch: "rt-1", seq: 0 }, type: "sync:snapshot" });

        expect(
            parseSessionWsServerMessage({
                cursor: { epoch: "rt-1", seq: 3 },
                snapshot: {
                    baseEntryCount: 2,
                    entries: { meta: { entryCount: 10 }, mode: "http" },
                    entriesVersion: "3:1.5.2",
                    liveMessage: null,
                    pendingUiRequests: [],
                    state: stateSnapshot,
                    uiState: EMPTY_SESSION_UI_STATE,
                },
                type: "sync:snapshot",
            }),
        ).toMatchObject({
            snapshot: { entries: { meta: { entryCount: 10 }, mode: "http" } },
            type: "sync:snapshot",
        });

        expect(
            parseSessionWsServerMessage({
                cursor: { epoch: "rt-1", seq: 3 },
                deltas: [
                    { payload: { event: { type: "agent_start" }, kind: "agent_event" }, seq: 2 },
                    {
                        payload: {
                            baseEntryCount: 1,
                            entries: { data: [{ type: "message" }], mode: "inline" },
                            entriesVersion: "3:1.5.2",
                            kind: "entries_appended",
                        },
                        seq: 3,
                    },
                ],
                fromSeq: 1,
                type: "sync:replay",
            }),
        ).toMatchObject({ cursor: { epoch: "rt-1", seq: 3 }, fromSeq: 1, type: "sync:replay" });

        expect(
            parseSessionWsServerMessage({
                cursor: { epoch: "rt-1", seq: 4 },
                delta: {
                    kind: "state_patched",
                    patch: {
                        messageCount: 4,
                        model: {
                            contextWindow: 272_000,
                            id: "gpt-5",
                            name: "GPT-5",
                            provider: "openai",
                            reasoning: true,
                        },
                    },
                },
                type: "sync:delta",
            }),
        ).toMatchObject({ cursor: { epoch: "rt-1", seq: 4 }, type: "sync:delta" });

        expect(parseSessionWsServerMessage({ command: "abort", success: true, type: "rpc:response" })).toEqual({
            command: "abort",
            success: true,
            type: "rpc:response",
        });
        expect(parseSessionWsServerMessage({ command: "abort", success: false, type: "rpc:response" })).toBeNull();
        expect(parseSessionWsServerMessage({ command: "made_up", success: true, type: "rpc:response" })).toBeNull();
        expect(parseSessionWsServerMessage({ code: "invalid_json", message: "Bad JSON", type: "rpc:error" })).toEqual({
            code: "invalid_json",
            message: "Bad JSON",
            type: "rpc:error",
        });
        expect(parseSessionWsServerMessage({ type: "unknown_type" })).toBeNull();
    });
});

describe("extension dialog request decoding", () => {
    const dialogBase = { id: "req-1", type: "extension_ui_request" } as const;

    it("accepts each interactive method with its required fields", () => {
        expect(
            parseExtensionDialogRequest({
                ...dialogBase,
                method: "select",
                options: ["a", "b"],
                title: "Pick a branch",
            }),
        ).toEqual({ ...dialogBase, method: "select", options: ["a", "b"], title: "Pick a branch" });
        expect(
            parseExtensionDialogRequest({
                ...dialogBase,
                message: "This resumes the turn.",
                method: "confirm",
                title: "Continue?",
            }),
        ).toEqual({ ...dialogBase, message: "This resumes the turn.", method: "confirm", title: "Continue?" });
        expect(
            parseExtensionDialogRequest({ ...dialogBase, method: "input", placeholder: "a name", title: "Name" }),
        ).toEqual({ ...dialogBase, method: "input", placeholder: "a name", title: "Name" });
        expect(
            parseExtensionDialogRequest({ ...dialogBase, method: "editor", prefill: "text", title: "Edit" }),
        ).toEqual({ ...dialogBase, method: "editor", prefill: "text", title: "Edit" });
    });

    it("keeps an optional timeout only when it is a finite non-negative number", () => {
        expect(
            parseExtensionDialogRequest({
                ...dialogBase,
                message: "Now.",
                method: "confirm",
                timeout: 5000,
                title: "Go?",
            }),
        ).toEqual({ ...dialogBase, message: "Now.", method: "confirm", timeout: 5000, title: "Go?" });
        expect(
            parseExtensionDialogRequest({
                ...dialogBase,
                message: "Now.",
                method: "confirm",
                timeout: 0,
                title: "Go?",
            }),
        ).toEqual({ ...dialogBase, message: "Now.", method: "confirm", timeout: 0, title: "Go?" });
    });

    it("accepts a select with no options", () => {
        expect(
            parseExtensionDialogRequest({ ...dialogBase, method: "select", options: [], title: "Nothing to pick" }),
        ).toEqual({ ...dialogBase, method: "select", options: [], title: "Nothing to pick" });
    });

    it("rejects malformed or incomplete dialog requests", () => {
        expect(parseExtensionDialogRequest(null)).toBeNull();
        expect(parseExtensionDialogRequest("select")).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "select", title: "Pick" })).toBeNull();
        expect(
            parseExtensionDialogRequest({ ...dialogBase, method: "select", options: ["a", 2], title: "Pick" }),
        ).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "select", options: [] })).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "confirm", title: "Go?" })).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, message: 3, method: "confirm", title: "Go?" })).toBeNull();
        expect(
            parseExtensionDialogRequest({ ...dialogBase, method: "input", placeholder: 3, title: "Name" }),
        ).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "editor", prefill: 3, title: "Edit" })).toBeNull();
        expect(
            parseExtensionDialogRequest({
                ...dialogBase,
                message: "Now.",
                method: "confirm",
                timeout: -1,
                title: "Go?",
            }),
        ).toBeNull();
        expect(
            parseExtensionDialogRequest({
                ...dialogBase,
                message: "Now.",
                method: "confirm",
                timeout: Number.POSITIVE_INFINITY,
                title: "Go?",
            }),
        ).toBeNull();
        expect(
            parseExtensionDialogRequest({
                message: "Now.",
                method: "confirm",
                title: "Go?",
                type: "extension_ui_request",
            }),
        ).toBeNull();
    });

    it("rejects extension UI requests that are not dialogs", () => {
        expect(parseExtensionDialogRequest({ ...dialogBase, message: "Heads up", method: "notify" })).toBeNull();
        expect(
            parseExtensionDialogRequest({ ...dialogBase, method: "setStatus", statusKey: "k", statusText: "v" }),
        ).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "setWidget", widgetKey: "k" })).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "setTitle", title: "T" })).toBeNull();
        expect(parseExtensionDialogRequest({ ...dialogBase, method: "set_editor_text", text: "hello" })).toBeNull();
    });
});

describe("editor text request decoding", () => {
    const base = { id: "req-1", method: "set_editor_text", type: "extension_ui_request" } as const;

    it("returns the text of a valid command, including an empty draft", () => {
        expect(parseSetEditorTextRequest({ ...base, text: "Summarize the diff" })).toEqual({
            text: "Summarize the diff",
        });
        expect(parseSetEditorTextRequest({ ...base, text: "" })).toEqual({ text: "" });
    });

    it("rejects other methods and malformed text", () => {
        expect(parseSetEditorTextRequest(null)).toBeNull();
        expect(parseSetEditorTextRequest({ ...base })).toBeNull();
        expect(parseSetEditorTextRequest({ ...base, text: 3 })).toBeNull();
        expect(parseSetEditorTextRequest({ ...base, text: "x", type: "other" })).toBeNull();
        expect(parseSetEditorTextRequest({ ...base, method: "notify", text: "x" })).toBeNull();
        expect(
            parseSetEditorTextRequest({ method: "set_editor_text", text: "x", type: "extension_ui_request" }),
        ).toBeNull();
    });
});

describe("session ui state decoding", () => {
    it("accepts statuses, widgets, and a title", () => {
        expect(
            parseSessionUiState({
                statuses: [{ key: "lint", text: "clean" }],
                title: "Working",
                widgets: [
                    { key: "todo", lines: ["one", "two"], placement: "belowEditor" },
                    { key: "plan", lines: ["step"] },
                ],
            }),
        ).toEqual({
            statuses: [{ key: "lint", text: "clean" }],
            title: "Working",
            widgets: [
                { key: "todo", lines: ["one", "two"], placement: "belowEditor" },
                { key: "plan", lines: ["step"], placement: "aboveEditor" },
            ],
        });
        expect(parseSessionUiState(EMPTY_SESSION_UI_STATE)).toEqual(EMPTY_SESSION_UI_STATE);
    });

    it("rejects malformed chrome", () => {
        expect(parseSessionUiState(null)).toBeNull();
        expect(parseSessionUiState({ statuses: [], widgets: [] })).toBeNull();
        expect(parseSessionUiState({ statuses: [{ key: "a" }], title: null, widgets: [] })).toBeNull();
        expect(parseSessionUiState({ statuses: [], title: null, widgets: [{ key: "w", lines: ["a", 2] }] })).toBeNull();
        expect(
            parseSessionUiState({
                statuses: [],
                title: null,
                widgets: [{ key: "w", lines: ["a"], placement: "side" }],
            }),
        ).toBeNull();
        expect(parseSessionUiState({ statuses: [], title: 3, widgets: [] })).toBeNull();
    });
});

describe("session ui chrome request decoding", () => {
    const base = { id: "req-1", type: "extension_ui_request" } as const;

    it("decodes status, widget, and title commands", () => {
        expect(
            parseSessionUiChromeRequest({ ...base, method: "setStatus", statusKey: "lint", statusText: "clean" }),
        ).toEqual({ key: "lint", kind: "status", text: "clean" });
        expect(
            parseSessionUiChromeRequest({ ...base, method: "setStatus", statusKey: "lint", statusText: undefined }),
        ).toEqual({ key: "lint", kind: "status", text: undefined });
        expect(
            parseSessionUiChromeRequest({
                ...base,
                method: "setWidget",
                widgetKey: "todo",
                widgetLines: ["one", "two"],
                widgetPlacement: "belowEditor",
            }),
        ).toEqual({ key: "todo", kind: "widget", lines: ["one", "two"], placement: "belowEditor" });
        expect(
            parseSessionUiChromeRequest({ ...base, method: "setWidget", widgetKey: "todo", widgetLines: ["one"] }),
        ).toEqual({ key: "todo", kind: "widget", lines: ["one"], placement: "aboveEditor" });
        expect(
            parseSessionUiChromeRequest({ ...base, method: "setWidget", widgetKey: "todo", widgetLines: undefined }),
        ).toEqual({ key: "todo", kind: "widget", lines: undefined, placement: "aboveEditor" });
        expect(parseSessionUiChromeRequest({ ...base, method: "setTitle", title: "Working" })).toEqual({
            kind: "title",
            title: "Working",
        });
    });

    it("rejects non-chrome methods and malformed fields", () => {
        expect(parseSessionUiChromeRequest(null)).toBeNull();
        expect(parseSessionUiChromeRequest({ ...base, message: "Heads up", method: "notify" })).toBeNull();
        expect(parseSessionUiChromeRequest({ ...base, method: "setStatus", statusKey: 3 })).toBeNull();
        expect(parseSessionUiChromeRequest({ ...base, method: "setStatus", statusKey: "a", statusText: 3 })).toBeNull();
        expect(
            parseSessionUiChromeRequest({ ...base, method: "setWidget", widgetKey: "a", widgetLines: [1] }),
        ).toBeNull();
        expect(
            parseSessionUiChromeRequest({
                ...base,
                method: "setWidget",
                widgetKey: "a",
                widgetLines: ["x"],
                widgetPlacement: "side",
            }),
        ).toBeNull();
        expect(parseSessionUiChromeRequest({ ...base, method: "setTitle", title: 3 })).toBeNull();
    });

    it("parses all RpcExtensionUIRequest variants at the wire boundary and rejects malformed ones", () => {
        expect(
            parseRpcExtensionUiRequest({
                id: "n1",
                message: "Saved",
                method: "notify",
                notifyType: "warning",
                type: "extension_ui_request",
            }),
        ).toEqual({
            id: "n1",
            message: "Saved",
            method: "notify",
            notifyType: "warning",
            type: "extension_ui_request",
        });
        expect(
            parseRpcExtensionUiRequest({
                id: "n2",
                message: "Saved",
                method: "notify",
                notifyType: "bogus",
                type: "extension_ui_request",
            }),
        ).toBeNull();
        expect(
            parseRpcExtensionUiRequest({
                id: "d1",
                method: "select",
                title: "Pick",
                type: "extension_ui_request",
            }),
        ).toBeNull();

        expect(
            parseSessionWsServerMessage({
                cursor: { epoch: "rt-1", seq: 5 },
                delta: {
                    kind: "ui_request",
                    request: {
                        id: "n3",
                        message: "Bad tone",
                        method: "notify",
                        notifyType: "critical",
                        type: "extension_ui_request",
                    },
                },
                type: "sync:delta",
            }),
        ).toBeNull();

        expect(
            parseSessionWsServerMessage({
                cursor: { epoch: "rt-1", seq: 0 },
                snapshot: {
                    baseEntryCount: 0,
                    entries: { data: [], mode: "inline" },
                    entriesVersion: "3:1.5.2",
                    liveMessage: null,
                    pendingUiRequests: [
                        { id: "n4", message: "Not a dialog", method: "notify", type: "extension_ui_request" },
                    ],
                    state: {
                        autoCompactionEnabled: true,
                        contextUsage: null,
                        cwd: "/tmp/project",
                        followUpMessages: [],
                        followUpMode: "all",
                        isCompacting: false,
                        isStreaming: false,
                        messageCount: 0,
                        model: null,
                        name: null,
                        routedModel: null,
                        sessionId: "session-1",
                        steeringMessages: [],
                        steeringMode: "one-at-a-time",
                        thinkingLevel: "medium",
                    },
                    uiState: EMPTY_SESSION_UI_STATE,
                },
                type: "sync:snapshot",
            }),
        ).toBeNull();

        expect(
            parseSessionStateSnapshot({
                autoCompactionEnabled: true,
                contextUsage: { contextWindow: 1000, percent: 0, tokens: -1 },
                cwd: "/tmp/project",
                followUpMessages: [],
                followUpMode: "all",
                isCompacting: false,
                isStreaming: false,
                messageCount: 0,
                model: null,
                name: null,
                routedModel: null,
                sessionId: "session-1",
                steeringMessages: [],
                steeringMode: "one-at-a-time",
                thinkingLevel: "medium",
            }),
        ).toBeNull();
    });
});
