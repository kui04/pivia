import type { SessionSnapshot, SessionState, SessionUiDialogRequest, SessionUiState } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { ToastProvider } from "@components";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import type { CachedSessionEntry } from "@/core/cache";

import { toastManager } from "@/core/toast";

import type { SessionData, SessionStore } from "../../store";
import type { SessionClient } from "../../store/types";

import { createSessionStore } from "../../store/store";
import { SessionPanel, type SessionPanelProps } from "./SessionPanel";

const SESSION_ID = "sess_01JQ8V9XYZ3K2M";

const SAMPLE_ENTRIES: readonly CachedSessionEntry[] = [
    {
        id: "u-1",
        message: {
            content: "Review the recessed extension dock alignment.",
            role: "user",
            timestamp: 1_700_000_001_000,
        },
        parentId: null,
        timestamp: "2026-01-01T09:00:01.000Z",
        type: "message",
    },
    {
        id: "a-1",
        message: {
            api: "anthropic-messages",
            content: [
                {
                    thinking: "Checking Composer padding (16px horizontal) vs ExtensionUiChrome inset.",
                    type: "thinking",
                },
                {
                    arguments: { path: "packages/web/src/features/session/components/ExtensionUi" },
                    id: "tc-1",
                    name: "ls",
                    type: "toolCall",
                },
                {
                    text: "The recessed dock sits flush beneath the composer card with segmented monospace status pills and an upward widget popover.",
                    type: "text",
                },
            ],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "toolUse",
            timestamp: 1_700_000_005_000,
            usage: {
                cacheRead: 28_000,
                cacheWrite: 0,
                cost: { cacheRead: 0.01, cacheWrite: 0, input: 0.02, output: 0.03, total: 0.06 },
                input: 1200,
                output: 340,
                totalTokens: 29_540,
            },
        },
        parentId: "u-1",
        timestamp: "2026-01-01T09:00:05.000Z",
        type: "message",
    },
    {
        id: "tr-1",
        message: {
            content: [{ text: "ExtensionUiChrome.tsx\nExtensionUiDialog.tsx\nExtensionUiPrompt.tsx", type: "text" }],
            isError: false,
            role: "toolResult",
            timestamp: 1_700_000_006_000,
            toolCallId: "tc-1",
            toolName: "ls",
        },
        parentId: "a-1",
        timestamp: "2026-01-01T09:00:06.000Z",
        type: "message",
    },
    {
        id: "a-2",
        message: {
            api: "anthropic-messages",
            content: [
                {
                    text: "Everything passes typecheck, unit tests, and Storybook checks.",
                    type: "text",
                },
            ],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "stop",
            timestamp: 1_700_000_008_000,
            usage: {
                cacheRead: 30_000,
                cacheWrite: 0,
                cost: { cacheRead: 0.01, cacheWrite: 0, input: 0.02, output: 0.02, total: 0.05 },
                input: 1400,
                output: 180,
                totalTokens: 31_580,
            },
        },
        parentId: "tr-1",
        timestamp: "2026-01-01T09:00:08.000Z",
        type: "message",
    },
];

const SAMPLE_STATE: SessionState = {
    autoCompactionEnabled: true,
    contextUsage: {
        contextWindow: 200_000,
        percent: 15.8,
        tokens: 31_580,
    },
    followUpMessages: [],
    followUpMode: "one-at-a-time",
    isCompacting: false,
    isStreaming: false,
    model: {
        contextWindow: 200_000,
        id: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        provider: "anthropic",
        reasoning: true,
    },
    steeringMessages: [],
    steeringMode: "one-at-a-time",
    thinkingLevel: "medium",
};

const SAMPLE_UI_STATE: SessionUiState = {
    statuses: [
        { key: "usage", text: "\u001b[32m5h ███░░░░░░░ 32%\u001b[0m  7d ░░░░░░░░░░ 7%" },
        { key: "syntax", text: "syntax-guard: 24 langs" },
    ],
    title: null,
    widgets: [
        {
            key: "plan",
            lines: ["Active task: SessionPanel assembly", "Next: Workspace panel wiring"],
            placement: "aboveEditor",
        },
    ],
};

const SAMPLE_PROMPT_REQUEST: SessionUiDialogRequest = {
    id: "req-confirm-deploy",
    message: "Apply the staged session panel changes?",
    method: "confirm",
    title: "Confirm action",
    type: "extension_ui_request",
};

const sendSessionCommandMock = fn<SessionClient["sendSessionCommand"]>(() =>
    Promise.resolve({
        requestId: "r-cmd",
        result: { disposition: "started", type: "prompt" },
        sessionId: SESSION_ID,
        type: "session:command-result",
    }),
);
const sendSessionUiResponseMock = fn<SessionClient["sendSessionUiResponse"]>(() =>
    Promise.resolve({ requestId: "r-ui", sessionId: SESSION_ID, type: "session:ui-response-result" }),
);
const retryTranscriptMock = fn<SessionClient["getTranscript"]>(() =>
    Promise.resolve({
        entries: { data: [...SAMPLE_ENTRIES], mode: "inline" },
        entriesVersion: "v1",
        leafId: "a-2",
        mode: "full",
    }),
);

function makeMockClient(): SessionClient {
    return {
        attachSession: fn<SessionClient["attachSession"]>(() =>
            Promise.resolve({ requestId: "r-attach", snapshot: makeSnapshot(), type: "session:attached" }),
        ),
        detachSession: fn<SessionClient["detachSession"]>(() =>
            Promise.resolve({ requestId: "r-detach", sessionId: SESSION_ID, type: "session:detached" }),
        ),
        getTranscript: retryTranscriptMock,
        sendSessionCommand: sendSessionCommandMock,
        sendSessionUiResponse: sendSessionUiResponseMock,
    };
}

function makeSeededStore(patch: Partial<SessionData>): SessionStore {
    const created = createSessionStore({ client: makeMockClient(), sessionId: SESSION_ID });
    if (patch.attachment?.kind === "attached") {
        // Hydrate host context synchronously without an in-flight attachSession resolving over `patch`.
        created.actions.attachSnapshot("host-local", makeSnapshot());
    }
    created.store.setState(patch);
    return created;
}

function makeSnapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
    return {
        config: {
            models: [
                {
                    model: SAMPLE_STATE.model!,
                    thinkingLevels: ["off", "low", "medium", "high"],
                },
            ],
            skills: [],
            slashCommands: [{ description: "Summarize changes", name: "check", source: "prompt" }],
        },
        liveMessage: null,
        pendingUiRequests: [],
        sessionId: SESSION_ID,
        state: SAMPLE_STATE,
        transcript: {
            entries: { data: [...SAMPLE_ENTRIES], mode: "inline" },
            entriesVersion: "v1",
            leafId: "a-2",
            mode: "full",
        },
        ui: SAMPLE_UI_STATE,
        ...overrides,
    };
}

function makeSnapshotStore(overrides: Partial<SessionSnapshot> = {}): SessionStore {
    const created = createSessionStore({ client: makeMockClient(), sessionId: SESSION_ID });
    created.actions.handleStreamMessage({
        sessionId: SESSION_ID,
        snapshot: makeSnapshot(overrides),
        type: "session:snapshot",
    });
    return created;
}

function SessionPanelHarness({
    createStore,
    ...props
}: { readonly createStore?: (() => SessionStore) | undefined } & Omit<SessionPanelProps, "store">) {
    const [store] = useState<SessionStore | undefined>(() => createStore?.());
    return (
        <ToastProvider position="top-center" toastManager={toastManager}>
            <div style={{ blockSize: "100dvb", display: "flex", flexDirection: "column" }}>
                <SessionPanel {...props} store={store} />
            </div>
        </ToastProvider>
    );
}

const DEFAULT_HEADER: NonNullable<SessionPanelProps["header"]> = {
    focused: true,
    headingLevel: 1,
    onToggleSidebar: fn(),
    panelCount: 1,
    session: {
        cwd: "/home/dev/pivia-rewrite",
        id: SESSION_ID,
        title: "SessionPanel assembly",
    },
    showSidebarToggle: true,
    sidebarExpanded: true,
};

const meta = {
    args: {
        header: DEFAULT_HEADER,
        sessionId: SESSION_ID,
        socketConnected: true,
    },
    component: SessionPanelHarness,
    parameters: {
        layout: "fullscreen",
    },
    title: "Features/Session/SessionPanel",
} satisfies Meta<typeof SessionPanelHarness>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Connected: Story = {
    args: {
        createStore: () => makeSnapshotStore(),
    },
    play: async ({ canvasElement }) => {
        sendSessionCommandMock.mockClear();
        const canvas = within(canvasElement);

        await expect(canvas.getByRole("heading", { level: 1, name: "SessionPanel assembly" })).toBeVisible();
        await waitFor(() =>
            expect(canvas.getByText("Everything passes typecheck, unit tests, and Storybook checks.")).toBeVisible(),
        );
        await expect(canvas.getByText("syntax-guard: 24 langs")).not.toBeVisible();
        await userEvent.click(canvas.getByRole("button", { name: "Extension status and widgets" }));
        await waitFor(() => expect(canvas.getByText("syntax-guard: 24 langs")).toBeVisible(), { timeout: 2500 });

        const textbox = canvas.getByRole("textbox", { name: "Message" });
        await userEvent.type(textbox, "Run final build");
        await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
        await expect(sendSessionCommandMock).toHaveBeenCalledWith(SESSION_ID, {
            message: "Run final build",
            type: "prompt",
        });

        await userEvent.click(canvas.getByRole("button", { name: /Session actions/ }));
        await userEvent.click(await screen.findByRole("menuitem", { name: "Tree" }));
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument(), { timeout: 2500 });
        const treeDialog = await screen.findByRole("dialog", { name: /Session Tree/i });
        await expect(within(treeDialog).getByRole("textbox", { name: "Filter session tree" })).toBeInTheDocument();
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("dialog", { name: /Session Tree/i })).not.toBeInTheDocument(), {
            timeout: 2500,
        });
    },
};

export const StreamingWithPrompt: Story = {
    args: {
        createStore: () =>
            makeSnapshotStore({
                liveMessage: {
                    api: "anthropic-messages",
                    content: [
                        { thinking: "Composing response in real time...", type: "thinking" },
                        { text: "Streaming reply chunk ", type: "text" },
                    ],
                    model: "claude-sonnet-4",
                    provider: "anthropic",
                    role: "assistant",
                    stopReason: "stop",
                    timestamp: 1_700_000_010_000,
                    usage: {
                        cacheRead: 0,
                        cacheWrite: 0,
                        cost: { cacheRead: 0, cacheWrite: 0, input: 100, output: 20, total: 0.01 },
                        input: 100,
                        output: 20,
                        totalTokens: 120,
                    },
                },
                pendingUiRequests: [SAMPLE_PROMPT_REQUEST],
                state: { ...SAMPLE_STATE, isStreaming: true },
            }),
    },
    play: async ({ canvasElement }) => {
        sendSessionUiResponseMock.mockClear();
        const canvas = within(canvasElement);

        const dialog = await screen.findByRole("dialog", { name: "Confirm action" });
        await userEvent.click(within(dialog).getByRole("button", { name: "Hide" }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm action" })).not.toBeInTheDocument());

        const promptButton = canvas.getByRole("button", { name: "Show extension prompt, 1 waiting" });
        await expect(promptButton).toBeVisible();
        await userEvent.click(promptButton);

        const reopened = await screen.findByRole("dialog", { name: "Confirm action" });
        await userEvent.click(within(reopened).getByRole("button", { name: "Confirm" }));
        await expect(sendSessionUiResponseMock).toHaveBeenCalledWith(SESSION_ID, {
            confirmed: true,
            id: "req-confirm-deploy",
            type: "extension_ui_response",
        });
    },
};

export const EmptySession: Story = {
    args: {
        createStore: () =>
            makeSnapshotStore({
                transcript: {
                    entries: { data: [], mode: "inline" },
                    entriesVersion: "v0",
                    leafId: null,
                    mode: "full",
                },
                ui: { statuses: [], title: null, widgets: [] },
            }),
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("heading", { name: "Empty session" })).toBeVisible();
        await expect(canvas.getByRole("textbox", { name: "Message" })).toBeEnabled();
    },
};

export const NoSessionSelected: Story = {
    args: {
        header: {
            ...DEFAULT_HEADER,
            session: null,
        },
        sessionId: null,
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("heading", { level: 1, name: "No session selected" })).toBeVisible();
        await expect(canvas.getByRole("heading", { level: 2, name: "Select a session" })).toBeVisible();
        await expect(canvas.getByRole("textbox", { name: "Message" })).toBeDisabled();
    },
};

export const Loading: Story = {
    args: {
        createStore: () =>
            makeSeededStore({
                attachment: { kind: "attaching" },
                transcript: { kind: "empty" },
            }),
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("status", { name: "Loading session" })).toBeVisible();
    },
};

export const SyncErrorToast: Story = {
    args: {
        createStore: () =>
            makeSeededStore({
                attachment: { kind: "attached" },
                runtime: {
                    config: makeSnapshot().config,
                    liveActivity: { kind: "idle" },
                    liveMessage: null,
                    liveToolExecutions: {},
                    pendingUiRequests: [],
                    state: SAMPLE_STATE,
                    ui: { statuses: [], title: null, widgets: [] },
                },
                transcript: {
                    entries: SAMPLE_ENTRIES,
                    entriesVersion: "v1",
                    kind: "loaded",
                    leafId: "a-2",
                    sync: { kind: "error", message: "Gateway timeout" },
                },
            }),
    },
    play: async ({ canvasElement }) => {
        retryTranscriptMock.mockClear();
        const canvas = within(canvasElement);
        // High-priority Base UI toasts announce through a separate live region and keep aria-hidden="true" while unfocused.
        const toast = await waitFor(() => {
            const match = screen
                .getAllByText("Transcript sync failed")
                .map((node) => node.closest("[data-slot='toast']"))
                .find((node): node is HTMLElement => node instanceof HTMLElement);
            if (match === undefined) {
                throw new Error("Expected toast card to be mounted");
            }
            return match;
        });
        await waitFor(() => expect(toast).toBeVisible());
        await expect(within(toast).getByText("Gateway timeout")).toBeVisible();
        await waitFor(() =>
            expect(canvas.getByText("Everything passes typecheck, unit tests, and Storybook checks.")).toBeVisible(),
        );
        await userEvent.click(within(toast).getByRole("button", { hidden: true, name: "Retry" }));
        await expect(retryTranscriptMock).toHaveBeenCalledTimes(1);
    },
};
