import type { SessionState } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import type { CachedSessionEntry } from "@/core/cache";

import { Topbar, type TopbarProps, type TopbarSessionInfo } from "./Topbar";

const SAMPLE_SESSION: TopbarSessionInfo = {
    cwd: "/home/dev/pivia-rewrite",
    id: "sess_01JQ8V9XYZ3K2M",
    title: "Sidebar UI rewrite",
};

const SAMPLE_STATE: SessionState = {
    autoCompactionEnabled: true,
    contextUsage: {
        contextWindow: 512_000,
        percent: 33.1,
        tokens: 169_500,
    },
    followUpMessages: [],
    followUpMode: "one-at-a-time",
    isCompacting: false,
    isStreaming: false,
    model: {
        contextWindow: 512_000,
        id: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        provider: "anthropic",
        reasoning: true,
    },
    steeringMessages: [],
    steeringMode: "one-at-a-time",
    thinkingLevel: "high",
};

const SAMPLE_ENTRIES: readonly CachedSessionEntry[] = [
    {
        id: "u-1",
        message: { content: "Audit session stats", role: "user", timestamp: 1 },
        parentId: null,
        timestamp: "2026-01-01T00:00:01.000Z",
        type: "message",
    },
    {
        id: "a-1",
        message: {
            api: "anthropic-messages",
            content: [
                { arguments: {}, id: "tc-1", name: "read", type: "toolCall" },
                { text: "Done", type: "text" },
            ],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "toolUse",
            timestamp: 2,
            usage: {
                cacheRead: 972_100,
                cacheWrite: 18_000,
                cost: { cacheRead: 0.25, cacheWrite: 0.12, input: 0.22, output: 0.188, total: 0.778 },
                input: 250_400,
                output: 32_600,
                totalTokens: 1_273_100,
            },
        },
        parentId: "u-1",
        timestamp: "2026-01-01T00:00:02.000Z",
        type: "message",
    },
    {
        id: "a-2",
        message: {
            api: "openai-responses",
            content: [{ text: "Summary", type: "text" }],
            model: "gpt-4o-mini",
            provider: "openai",
            role: "assistant",
            stopReason: "stop",
            timestamp: 3,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0.022, output: 0.03, total: 0.052 },
                input: 150_000,
                output: 10_000,
                totalTokens: 160_000,
            },
        },
        parentId: "a-1",
        timestamp: "2026-01-01T00:00:03.000Z",
        type: "message",
    },
];

const meta = {
    args: {
        closing: false,
        compacting: false,
        entries: SAMPLE_ENTRIES,
        onClosePanel: fn(),
        onCompactSession: fn(),
        onCopySessionId: fn(),
        onDetachSession: fn(),
        onOpenTree: fn(),
        onReattachSession: fn(),
        onRenameSession: fn(),
        onToggleSidebar: fn(),
        panelCount: 1,
        runtimeReady: true,
        session: SAMPLE_SESSION,
        showSidebarToggle: true,
        sidebarExpanded: true,
        state: SAMPLE_STATE,
    },
    argTypes: {
        entries: { control: false },
        session: { control: false },
        state: { control: false },
    },
    component: Topbar,
    decorators: [
        (Story) => (
            <div
                style={{
                    background: "var(--color-surface)",
                    minBlockSize: "16rem",
                    paddingBlockStart: "var(--space-8)",
                }}
            >
                <Story />
            </div>
        ),
    ],
    title: "Features/Session/Topbar",
} satisfies Meta<TopbarProps>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);

        await expect(canvas.getByRole("heading", { level: 1, name: "Sidebar UI rewrite" })).toBeVisible();

        // Open session actions menu and check exact items (no Split or Clone).
        await userEvent.click(canvas.getByRole("button", { name: "Session actions" }));
        const menu = await screen.findByRole("menu");
        await expect(within(menu).getByRole("menuitem", { name: "Reattach" })).toBeInTheDocument();
        await expect(within(menu).queryByRole("menuitem", { name: "Clone" })).not.toBeInTheDocument();
        await expect(within(menu).queryByRole("menuitem", { name: "Close panel" })).not.toBeInTheDocument();

        await userEvent.click(within(menu).getByRole("menuitem", { name: "Tree" }));
        await expect(args.onOpenTree).toHaveBeenCalledWith(SAMPLE_SESSION.id);
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

        // Reattach opens AlertDialog confirmation before invoking callback.
        await userEvent.click(canvas.getByRole("button", { name: "Session actions" }));
        const reopenedMenu = await screen.findByRole("menu");
        await userEvent.click(within(reopenedMenu).getByRole("menuitem", { name: "Reattach" }));
        const alertDialog = await screen.findByRole("alertdialog", { name: "Reattach session?" });
        await userEvent.click(within(alertDialog).getByRole("button", { name: "Reattach" }));
        await expect(args.onReattachSession).toHaveBeenCalledWith(SAMPLE_SESSION.id);
        await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(), { timeout: 2500 });

        // Open Context dashboard popover on the left of the menu.
        await userEvent.click(canvas.getByRole("button", { name: "Context 33.1% used" }));
        const dashboard = await screen.findByRole("dialog", { name: "Session context and usage" });
        await expect(within(dashboard).getByText("33.1% used")).toBeInTheDocument();
        await expect(within(dashboard).getByText("anthropic/claude-sonnet-4")).toBeInTheDocument();
        await expect(within(dashboard).getByText("openai/gpt-4o-mini")).toBeInTheDocument();

        await userEvent.click(within(dashboard).getByRole("button", { name: "Compact" }));
        await expect(args.onCompactSession).toHaveBeenCalledWith(SAMPLE_SESSION.id);

        await userEvent.click(within(dashboard).getByRole("button", { name: "Copy session ID" }));
        await expect(args.onCopySessionId).toHaveBeenCalledWith(SAMPLE_SESSION.id);
    },
};

export const Empty: Story = {
    args: {
        entries: [],
        session: null,
        sidebarExpanded: false,
        state: null,
    },
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("heading", { level: 1, name: "No session selected" })).toBeVisible();
        await expect(canvas.queryByRole("button", { name: "Session actions" })).not.toBeInTheDocument();

        await userEvent.click(canvas.getByRole("button", { name: "Show sessions" }));
        await expect(args.onToggleSidebar).toHaveBeenCalled();
    },
};

export const MultiPanelWarning: Story = {
    args: {
        focused: false,
        headingLevel: 2,
        panelCount: 2,
        showSidebarToggle: false,
        state: {
            ...SAMPLE_STATE,
            contextUsage: {
                contextWindow: 512_000,
                percent: 78.4,
                tokens: 401_400,
            },
        },
    },
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("heading", { level: 2, name: "Sidebar UI rewrite" })).toBeVisible();

        await userEvent.click(canvas.getByRole("button", { name: "Session actions (Sidebar UI rewrite)" }));
        const closeItem = await screen.findByRole("menuitem", { name: "Close panel" });
        await userEvent.click(closeItem);
        await expect(args.onClosePanel).toHaveBeenCalled();
    },
};
