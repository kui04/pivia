import type { SessionCommand, SessionConfig, SessionModelOption, SessionState } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "@components";
import { type ReactElement, useState } from "react";
import { expect, fireEvent, fn, screen, userEvent, waitFor, within } from "storybook/test";

import type { SessionEditorTextCommand } from "../../store";

import { Composer, type ComposerProps } from "./Composer";
import styles from "./Composer.stories.module.css";

const MODELS: readonly SessionModelOption[] = [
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
    {
        model: {
            contextWindow: 272_000,
            id: "gpt-5",
            name: "GPT-5",
            provider: "openai",
            reasoning: true,
        },
        thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    },
    {
        model: {
            contextWindow: 1_000_000,
            id: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            provider: "google",
            reasoning: true,
        },
        thinkingLevels: ["off", "low", "high"],
    },
    {
        model: {
            contextWindow: 128_000,
            id: "gpt-4o-mini",
            name: "GPT-4o mini",
            provider: "openai",
            reasoning: false,
        },
        thinkingLevels: ["off"],
    },
];

function makeConfig(overrides: Partial<SessionConfig> = {}): SessionConfig {
    return {
        models: [...MODELS],
        skills: [
            {
                description: "Summarize unstaged workspace changes",
                name: "review-diff",
            },
        ],
        slashCommands: [
            {
                description: "Summarize unstaged workspace changes",
                name: "skill:review-diff",
                source: "skill",
            },
            {
                description: "Run project checks",
                name: "check",
                source: "prompt",
            },
        ],
        ...overrides,
    };
}

function makeState(overrides: Partial<SessionState> = {}): SessionState {
    return {
        autoCompactionEnabled: true,
        contextUsage: null,
        followUpMessages: [],
        followUpMode: "one-at-a-time",
        isCompacting: false,
        isStreaming: false,
        model: MODELS[0]?.model ?? null,
        steeringMessages: [],
        steeringMode: "one-at-a-time",
        thinkingLevel: "medium",
        ...overrides,
    };
}

function requireElement(element: Element | null, label: string): Element {
    if (element === null) {
        throw new Error(`Missing ${label}`);
    }
    return element;
}

const defaultSendCommand = fn((command: SessionCommand): Promise<Record<string, unknown>> =>
    Promise.resolve({ command }),
);

const meta = {
    args: {
        config: makeConfig(),
        connected: true,
        onNotify: fn(),
        onSendCommand: defaultSendCommand,
        state: makeState(),
    },
    argTypes: {
        config: { control: false },
        onNotify: { control: false },
        onSendCommand: { control: false },
        state: { control: false },
    },
    component: Composer,
    decorators: [
        (Story) => (
            <div className={styles.frame}>
                <Story />
            </div>
        ),
    ],
    parameters: {
        layout: "fullscreen",
    },
    title: "Features/Session/Composer",
} satisfies Meta<typeof Composer>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ args, canvasElement }) => {
        defaultSendCommand.mockClear();
        const canvas = within(canvasElement);
        const input = canvas.getByRole("textbox", { name: "Message" });

        await userEvent.type(input, "Summarize the changes");
        await userEvent.click(canvas.getByRole("button", { name: "Send message" }));

        await expect(defaultSendCommand).toHaveBeenCalledWith({
            message: "Summarize the changes",
            type: "prompt",
        });
        await expect(input).toHaveValue("");

        const modelButton = canvas.getByRole("button", { name: /^Model:/ });
        await expect(getComputedStyle(modelButton).backgroundColor).toBe("rgba(0, 0, 0, 0)");
        await userEvent.click(modelButton);
        const search = await screen.findByRole("combobox", { name: "Search models" });
        const modelPopup = requireElement(search.closest('[data-slot="popover"]'), "modelPopup");
        const modelOption = await screen.findByRole("option", { name: "Claude Sonnet 4" });
        const modelViewport = modelOption.closest('[data-slot="scroll-area-viewport"]');
        if (!(modelViewport instanceof HTMLElement)) {
            throw new Error("Missing model picker scroll viewport");
        }
        await expect(modelViewport.scrollWidth).toBeLessThanOrEqual(modelViewport.clientWidth);
        await waitFor(() =>
            expect(modelPopup.getBoundingClientRect().bottom).toBeLessThanOrEqual(
                modelButton.getBoundingClientRect().top,
            ),
        );
        await userEvent.type(search, "gpt5");
        await userEvent.click(await screen.findByRole("option", { name: "GPT-5" }));
        await expect(defaultSendCommand).toHaveBeenCalledWith({
            modelId: "gpt-5",
            provider: "openai",
            type: "set_model",
        });

        const thinkingButton = canvas.getByRole("button", { name: /^Thinking level:/ });
        await userEvent.click(thinkingButton);
        const highOption = await screen.findByRole("option", { name: "high" });
        const thinkingPopup = requireElement(highOption.closest('[data-slot="popover"]'), "thinkingPopup");
        await waitFor(() =>
            expect(thinkingPopup.getBoundingClientRect().bottom).toBeLessThanOrEqual(
                thinkingButton.getBoundingClientRect().top,
            ),
        );
        await userEvent.click(highOption);
        await expect(defaultSendCommand).toHaveBeenCalledWith({
            level: "high",
            type: "set_thinking_level",
        });

        await userEvent.type(input, "/comp");
        const compactOption = await screen.findByRole("option", { name: /\/compact/ });
        const commandViewport = compactOption.closest('[data-slot="scroll-area-viewport"]');
        if (!(commandViewport instanceof HTMLElement)) {
            throw new Error("Missing command list scroll viewport");
        }
        await expect(commandViewport.scrollWidth).toBeLessThanOrEqual(commandViewport.clientWidth);
        await userEvent.click(compactOption);
        await expect(input).toHaveValue("/compact ");
        await userEvent.keyboard("{Enter}");
        await expect(defaultSendCommand).toHaveBeenCalledWith({ type: "compact" });

        await userEvent.type(input, "/model{Enter}");
        await waitFor(() => expect(args.onNotify).toHaveBeenCalled());
    },
};

export const NonReasoningModel: Story = {
    args: {
        state: makeState({
            model: MODELS[3]?.model ?? null,
            thinkingLevel: "off",
        }),
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const thinkingButton = canvas.getByRole("button", { name: "Thinking level: off" });
        await expect(thinkingButton).toBeVisible();
        await expect(thinkingButton).toBeDisabled();
    },
};

export const Streaming: Story = {
    args: {
        state: makeState({ isStreaming: true }),
    },
    play: async ({ canvasElement }) => {
        defaultSendCommand.mockClear();
        const canvas = within(canvasElement);

        await expect(canvas.getByRole("button", { name: "Stop response" })).toBeVisible();
        await expect(canvas.queryByRole("button", { name: "Steer run" })).not.toBeInTheDocument();

        const input = canvas.getByRole("textbox", { name: "Message" });
        await userEvent.type(input, "Focus on tests");
        const steerButton = canvas.getByRole("button", { name: "Steer run" });
        await expect(steerButton).toBeVisible();

        await userEvent.click(steerButton);
        await expect(defaultSendCommand).toHaveBeenCalledWith({
            message: "Focus on tests",
            streamingBehavior: "steer",
            type: "prompt",
        });

        await userEvent.type(input, "Also check docs{Alt>}{Enter}{/Alt}");
        await expect(defaultSendCommand).toHaveBeenCalledWith({
            message: "Also check docs",
            streamingBehavior: "followUp",
            type: "prompt",
        });

        await userEvent.click(canvas.getByRole("button", { name: "Stop response" }));
        await expect(defaultSendCommand).toHaveBeenCalledWith({ type: "abort" });
    },
};

export const Attachments: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const fileInput = canvasElement.querySelector('input[type="file"]');
        if (!(fileInput instanceof HTMLInputElement)) {
            throw new Error("Missing file input");
        }
        const imageFile = new File(["fake-png"], "screenshot.png", { type: "image/png" });
        await userEvent.upload(fileInput, imageFile);

        const inspectButton = await canvas.findByRole("button", { name: "Inspect screenshot.png" });
        await expect(inspectButton).toBeVisible();
        await expect(canvas.getByText("screenshot.png")).toBeVisible();
        await expect(canvas.getByText("8B")).toBeVisible();

        await userEvent.click(inspectButton);
        const dialog = await screen.findByRole("dialog", { name: "Image viewer" });
        await expect(within(dialog).getByText("screenshot.png · 8B")).toBeInTheDocument();
        await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Image viewer" })).not.toBeInTheDocument());

        await userEvent.click(canvas.getByRole("button", { name: "Remove screenshot.png" }));
        await waitFor(() =>
            expect(canvas.queryByRole("button", { name: "Inspect screenshot.png" })).not.toBeInTheDocument(),
        );
    },
};

export const Unavailable: Story = {
    args: {
        connected: false,
        state: null,
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("textbox", { name: "Message" })).toBeDisabled();
        await expect(canvas.getByRole("button", { name: /^Model:/ })).toBeDisabled();
        await expect(canvas.getByRole("button", { name: /^Thinking level:/ })).toBeDisabled();
    },
};

const MANY_MODELS: readonly SessionModelOption[] = Array.from({ length: 20 }, (_, index) => ({
    model: {
        contextWindow: 200_000,
        id: `story-model-${index}`,
        name: `Story model ${index}`,
        provider: "openai",
        reasoning: false,
    },
    thinkingLevels: ["off"],
}));

export const HoverDoesNotScroll: Story = {
    args: {
        config: makeConfig({ models: [...MANY_MODELS] }),
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole("button", { name: /^Model:/ }));

        const firstOption = await screen.findByRole("option", { name: "Story model 0" });
        const viewport = firstOption.closest('[data-slot="scroll-area-viewport"]');
        if (!(viewport instanceof HTMLElement)) {
            throw new Error("The story did not render the model list viewport");
        }

        viewport.scrollTop = viewport.scrollHeight;
        const scrolledTop = viewport.scrollTop;
        await expect(scrolledTop).toBeGreaterThan(0);

        // Hovering a row clipped out of view moves the highlight and must not move the list.
        await fireEvent.mouseMove(firstOption);
        await expect(firstOption).toHaveAttribute("data-lit", "true");
        await expect(viewport.scrollTop).toBe(scrolledTop);

        // The keyboard cursor still reveals its row.
        const search = screen.getByRole("combobox", { name: "Search models" });
        search.focus();
        await userEvent.keyboard("{ArrowDown}");
        await waitFor(() => expect(viewport.scrollTop).toBeLessThan(scrolledTop));

        // The popup is a named dialog, so assistive technology can announce it.
        await expect(screen.getByRole("dialog", { name: "Model picker" })).toBeInTheDocument();

        // Close the picker so the a11y scan checks the resting composer like the other stories.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    },
};

const onOpenExtension = fn();
const onEditorTextApplied = fn<(sequence: number) => void>();

function EditorTextHarness(props: Omit<ComposerProps, "editorTextRequest" | "onEditorTextApplied">): ReactElement {
    const [request, setRequest] = useState<SessionEditorTextCommand>({
        sequence: 1,
        text: "Draft from the extension",
    });

    return (
        <>
            <Button
                onClick={() => {
                    setRequest((previous) => ({ sequence: previous.sequence + 1, text: "Replacement draft" }));
                }}
                type="button"
                variant="secondary"
            >
                New draft
            </Button>
            <Composer {...props} editorTextRequest={request} onEditorTextApplied={onEditorTextApplied} />
        </>
    );
}

export const ExtensionPrompt: Story = {
    args: {
        extensionPrompt: {
            count: 2,
            onOpen: onOpenExtension,
            reason: "Waiting for an extension answer.",
        },
    },
    play: async ({ canvasElement }) => {
        onOpenExtension.mockClear();
        const canvas = within(canvasElement);
        const input = canvas.getByRole("textbox", { name: "Message" });
        const button = canvas.getByRole("button", { name: "Show extension prompt, 2 waiting" });

        await expect(input).toBeDisabled();
        await expect(input).toHaveAttribute("placeholder", "Waiting for an extension answer.");
        await expect(canvas.queryByRole("button", { name: "Send message" })).not.toBeInTheDocument();
        await expect(canvas.queryByRole("button", { name: "Stop response" })).not.toBeInTheDocument();

        const badge = requireElement(
            canvasElement.querySelector('[data-slot="extension-prompt-badge"]'),
            "the extension prompt badge",
        );
        await expect(badge).toHaveAttribute("aria-hidden", "true");
        await expect(badge).toHaveTextContent("2");

        await userEvent.click(button);
        await expect(onOpenExtension).toHaveBeenCalledTimes(1);
    },
};

export const ExtensionPromptWhileStreaming: Story = {
    args: {
        extensionPrompt: {
            count: 1,
            onOpen: onOpenExtension,
            reason: "Waiting for an extension answer.",
        },
        state: makeState({ isStreaming: true }),
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);

        await expect(canvas.getByRole("button", { name: "Show extension prompt, 1 waiting" })).toBeVisible();
        await expect(canvas.queryByRole("button", { name: "Stop response" })).not.toBeInTheDocument();
        await expect(canvas.queryByRole("button", { name: "Steer run" })).not.toBeInTheDocument();
    },
};

export const EditorText: Story = {
    play: async ({ canvasElement }) => {
        onEditorTextApplied.mockClear();
        const canvas = within(canvasElement);
        const input = canvas.getByRole("textbox", { name: "Message" });

        await expect(input).toHaveValue("Draft from the extension");
        await userEvent.type(input, " (edited)");
        // The applied sequence must keep a later render from replacing the user edit.
        await expect(input).toHaveValue("Draft from the extension (edited)");

        await userEvent.click(canvas.getByRole("button", { name: "New draft" }));
        await waitFor(() => expect(input).toHaveValue("Replacement draft"));
        await expect(onEditorTextApplied).toHaveBeenLastCalledWith(2);
        await expect(input).toHaveFocus();
    },
    render: (args) => <EditorTextHarness {...args} />,
};
