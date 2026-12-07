import type { SessionConfig, SessionState, SessionUiState } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { Composer } from "../Composer";
import { ExtensionUiChrome } from "./ExtensionUiChrome";

const SAMPLE_CONFIG: SessionConfig = {
    models: [
        {
            model: {
                contextWindow: 200_000,
                id: "claude-sonnet-4",
                name: "Claude Sonnet 4",
                provider: "anthropic",
                reasoning: true,
            },
            thinkingLevels: ["off", "low", "medium", "high"],
        },
    ],
    skills: [],
    slashCommands: [],
};

const SAMPLE_STATE: SessionState = {
    autoCompactionEnabled: true,
    contextUsage: null,
    followUpMessages: [],
    followUpMode: "one-at-a-time",
    isCompacting: false,
    isStreaming: false,
    model: SAMPLE_CONFIG.models[0]?.model ?? null,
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
            lines: ["Active task: Extension UI", "Checks pending: typecheck, prek"],
            placement: "aboveEditor",
        },
        {
            key: "tips",
            lines: ["Press Esc to minimize pending extension prompts."],
            placement: "belowEditor",
        },
    ],
};

const TRUNCATED_UI_STATE: SessionUiState = {
    statuses: [{ key: "git", text: "2 files staged" }],
    title: null,
    widgets: [
        {
            key: "long-widget",
            lines: Array.from({ length: 12 }, (_, index) => `Widget line ${String(index + 1)}`),
            placement: "aboveEditor",
        },
    ],
};

const meta = {
    args: {
        uiState: SAMPLE_UI_STATE,
    },
    component: ExtensionUiChrome,
    decorators: [
        (Story) => (
            <div style={{ display: "grid", minHeight: "100dvh", padding: "32px 24px", placeItems: "end center" }}>
                <div style={{ position: "relative", width: "min(40rem, 100%)" }}>
                    <Story />
                    <Composer
                        config={SAMPLE_CONFIG}
                        connected={true}
                        onNotify={fn()}
                        onSendCommand={fn(() => Promise.resolve({}))}
                        state={SAMPLE_STATE}
                    />
                </div>
            </div>
        ),
    ],
    parameters: {
        layout: "fullscreen",
    },
    title: "Features/Session/ExtensionUiChrome",
} satisfies Meta<typeof ExtensionUiChrome>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WithComposer: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const toggle = canvas.getByRole("button", { name: "Extension status and widgets" });
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(canvas.getByText("syntax-guard: 24 langs")).not.toBeVisible();

        await userEvent.click(toggle);
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await waitFor(() => expect(canvas.getByText("5h ███░░░░░░░ 32% 7d ░░░░░░░░░░ 7%")).toBeVisible(), {
            timeout: 2500,
        });
        await expect(canvas.getByText("syntax-guard: 24 langs")).toBeVisible();

        const trigger = canvas.getByRole("button", { name: /Active task: Extension UI/ });
        await userEvent.click(trigger);

        const dialog = await screen.findByRole("dialog", { name: "Extension widgets" });
        await waitFor(
            async () => {
                await expect(within(dialog).getByText("Checks pending: typecheck, prek")).toBeVisible();
                await expect(
                    within(dialog).getByText("Press Esc to minimize pending extension prompts."),
                ).toBeVisible();
            },
            { timeout: 2500 },
        );

        await userEvent.keyboard("{Escape}");
        await waitFor(() =>
            expect(screen.queryByRole("dialog", { name: "Extension widgets" })).not.toBeInTheDocument(),
        );

        const pinButton = canvas.getByRole("button", { name: "Pin extension bar" });
        await expect(pinButton).toHaveAttribute("aria-pressed", "false");
        await userEvent.click(pinButton);

        const unpinButton = canvas.getByRole("button", { name: "Unpin extension bar" });
        await expect(unpinButton).toHaveAttribute("aria-pressed", "true");

        await userEvent.click(canvas.getByRole("textbox", { name: "Message" }));
        await expect(canvas.getByText("syntax-guard: 24 langs")).toBeVisible();

        await userEvent.click(unpinButton);
        await expect(canvas.getByRole("button", { name: "Pin extension bar" })).toHaveAttribute(
            "aria-pressed",
            "false",
        );
        await userEvent.click(canvas.getByRole("textbox", { name: "Message" }));
        await waitFor(() => expect(canvas.getByText("syntax-guard: 24 langs")).not.toBeVisible(), {
            timeout: 2500,
        });
    },
};

export const SegmentedEllipsis: Story = {
    args: {
        uiState: {
            statuses: [
                { key: "01-quota", text: "5h ███░░░░░░░ 32%  7d ░░░░░░░░░░ 7%" },
                { key: "02-guard", text: "syntax-guard: 24 langs active" },
                { key: "03-extra", text: "background-sync: indexing workspace modules" },
            ],
            title: null,
            widgets: [
                {
                    key: "notes",
                    lines: ["Detailed sync logs"],
                    placement: "belowEditor",
                },
            ],
        },
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole("button", { name: "Extension status and widgets" }));
        await waitFor(() => expect(canvas.getByText("background-sync: indexing workspace modules")).toBeVisible(), {
            timeout: 2500,
        });
        await expect(canvas.getByRole("button", { name: "Detailed sync logs" })).toBeVisible();
    },
};

export const StatusOnly: Story = {
    args: {
        uiState: {
            statuses: SAMPLE_UI_STATE.statuses,
            title: null,
            widgets: [],
        },
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole("button", { name: "Extension status and widgets" }));
        await waitFor(() => expect(canvas.getByText("syntax-guard: 24 langs")).toBeVisible(), { timeout: 2500 });
    },
};

export const WidgetOnly: Story = {
    args: {
        uiState: {
            statuses: [],
            title: null,
            widgets: [
                {
                    key: "plan",
                    lines: ["Active task: Extension UI", "Checks pending: typecheck, prek"],
                    placement: "aboveEditor",
                },
            ],
        },
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole("button", { name: "Extension status and widgets" }));
        await waitFor(() => expect(canvas.getByRole("button", { name: "Active task: Extension UI" })).toBeVisible(), {
            timeout: 2500,
        });
    },
};

export const TruncatedWidget: Story = {
    args: {
        uiState: TRUNCATED_UI_STATE,
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole("button", { name: "Extension status and widgets" }));
        const trigger = canvas.getByRole("button", { name: "Widget line 1" });
        await waitFor(() => expect(trigger).toBeVisible(), { timeout: 2500 });
        await userEvent.click(trigger);

        const dialog = await screen.findByRole("dialog", { name: "Extension widgets" });
        await waitFor(() => expect(within(dialog).getByText("Widget line 10")).toBeVisible());
        await expect(within(dialog).queryByText("Widget line 11")).not.toBeInTheDocument();
        await expect(within(dialog).getByText("... (widget truncated)")).toBeVisible();
    },
};
