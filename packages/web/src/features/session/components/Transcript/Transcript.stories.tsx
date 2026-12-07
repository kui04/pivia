import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "@components";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import type { TranscriptItem, TranscriptTurnItem } from "../../store";

import { collectQueuedEntries } from "./components";
import { Transcript } from "./Transcript";
import styles from "./Transcript.stories.module.css";

function buildLongConversation(turnCount: number): TranscriptItem[] {
    const items: TranscriptItem[] = [];

    for (let index = 1; index <= turnCount; index += 1) {
        items.push({
            id: `user-${index}`,
            images: [],
            kind: "user",
            text:
                index === turnCount
                    ? "Ship it."
                    : `Step ${index}: check the workspace transcript rules and report the verified output.`,
        });

        items.push({
            finalReply:
                index === turnCount
                    ? "Committed as `5af089f` on `main`. Every test and static check passed."
                    : `Completed step ${index}: verified component styling, accessibility attributes and the responsive layout.`,
            id: `turn-${index}`,
            kind: "turn",
            outcome: { kind: "completed" },
            steps: [
                {
                    id: `think-${index}`,
                    kind: "thinking",
                    redacted: false,
                    streaming: false,
                    thinking: `Reviewing step ${index} requirements before running the verification command.`,
                },
                {
                    arguments: { command: `pnpm test:unit -- --run step-${index}` },
                    argumentsError: null,
                    id: `tool-${index}`,
                    images: [],
                    kind: "toolCall",
                    nestedCalls: null,
                    output: `PASS step-${index}.test.ts\nTests 4 passed (4)`,
                    preview: { kind: "none" },
                    status: "done",
                    summary: `pnpm test:unit -- --run step-${index}`,
                    timing: { durationMs: 120 + index * 30, kind: "static" },
                    toolKind: "bash",
                    toolName: "bash",
                    warnings: [],
                },
            ],
            streaming: false,
            timing: { durationMs: 4_000 + index * 1_000, kind: "static" },
        });
    }

    return items;
}

function requireElement<T extends Element>(element: null | T, description: string): T {
    if (element === null) {
        throw new Error(`Expected ${description} to be mounted`);
    }
    return element;
}

function requireViewport(container: HTMLElement, description: string): HTMLDivElement {
    return requireElement(container.querySelector<HTMLDivElement>("[data-slot='scroll-area-viewport']"), description);
}

const longItems = buildLongConversation(8);
const longVirtualizedItems = buildLongConversation(100);

const DEFAULT_EXPANSION_ITEMS: TranscriptItem[] = [
    {
        billing: { approxCostUsd: 0.02, billedTokens: 3200 },
        id: "note-compact",
        kind: "note",
        text: "Compacted earlier exploratory turns into summary.",
        title: "Context compacted",
        tokensBefore: 18_400,
    },
    {
        content: "Keep batches small and verify with `prek run -a`.",
        id: "skill-1",
        kind: "skill",
        location: "/skills/workflow/SKILL.md",
        name: "workflow",
    },
    {
        customType: "handoff",
        id: "custom-1",
        images: [],
        kind: "custom",
        text: "Context transferred from main panel.",
    },
    {
        id: "user-1",
        images: [],
        kind: "user",
        text: "Update the token comment and check tests.",
    },
    {
        finalReply: "Updated `token.css` and verified all unit checks pass.",
        id: "turn-1",
        kind: "turn",
        outcome: { kind: "completed" },
        steps: [
            {
                id: "think-1",
                kind: "thinking",
                redacted: false,
                streaming: false,
                thinking: "Need to edit the token header and confirm line alignment first.",
            },
            {
                arguments: { path: "src/shared/styles/token.css" },
                argumentsError: null,
                id: "tool-1",
                images: [],
                kind: "toolCall",
                nestedCalls: null,
                output: "Updated 1 line",
                preview: {
                    diff: "@@ -1 +1 @@\n-/* old */\n+/* new */",
                    kind: "diff",
                },
                status: "done",
                summary: "src/shared/styles/token.css",
                timing: { durationMs: 45, kind: "static" },
                toolKind: "edit",
                toolName: "edit",
                warnings: [],
            },
        ],
        streaming: false,
        timing: { durationMs: 3_200, kind: "static" },
    },
    {
        command: "pnpm --filter @pivia/web test",
        excludeFromContext: true,
        id: "bash-1",
        kind: "bash",
        output: "Test Files  39 passed (39)\n      Tests  270 passed (270)",
        status: { kind: "succeeded" },
        truncation: { kind: "none" },
    },
];

const meta = {
    args: {
        items: DEFAULT_EXPANSION_ITEMS,
        onOpenLink: fn(),
    },
    argTypes: {
        items: { control: false },
        onOpenLink: { control: false },
    },
    component: Transcript,
    parameters: {
        layout: "fullscreen",
    },
    title: "Features/Session/Transcript",
} satisfies Meta<typeof Transcript>;

export default meta;

type Story = StoryObj<typeof meta>;

export const DefaultExpansionAndBlocks: Story = {
    args: {
        items: DEFAULT_EXPANSION_ITEMS,
        queuedEntries: collectQueuedEntries({
            followUpMessages: ["Run storybook check afterward"],
            steeringMessages: ["Keep thinking expanded by default"],
        }),
    },
    decorators: [
        (Story) => (
            <div className={styles.frame}>
                <Story />
            </div>
        ),
    ],
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);

        await waitFor(async () => {
            await expect(canvas.getByRole("button", { name: /Worked for 3\.2s/ })).toHaveAttribute(
                "aria-expanded",
                "true",
            );
            await expect(canvas.getByRole("button", { name: "Thoughts" })).toHaveAttribute("aria-expanded", "true");
            await expect(canvas.getByRole("button", { name: /Edit/ })).toHaveAttribute("aria-expanded", "false");
            await expect(canvas.getByRole("button", { name: /Context compacted/ })).toHaveAttribute(
                "aria-expanded",
                "false",
            );
            await expect(canvas.getByRole("button", { name: /\[skill\] workflow/ })).toHaveAttribute(
                "aria-expanded",
                "false",
            );
            await expect(canvas.getByRole("button", { name: /\[handoff\]/ })).toHaveAttribute("aria-expanded", "false");
        });

        await expect(canvas.getByText("Need to edit the token header and confirm line alignment first.")).toBeVisible();
        await expect(canvas.getByText(/Test Files\s+39 passed/)).toBeVisible();
        await expect(canvas.getByText("Steering")).toBeVisible();
    },
};

export const LongConversationInitialBottom: Story = {
    args: {
        items: longItems,
    },
    decorators: [
        (Story) => (
            <div className={styles.frame}>
                <Story />
            </div>
        ),
    ],
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const viewport = requireViewport(canvasElement, "the transcript scroll viewport");
        const content = requireElement(
            canvasElement.querySelector<HTMLElement>("[data-slot='scroll-area-content']"),
            "the scroll content container",
        );

        await waitFor(async () => {
            await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
            await expect(viewport.scrollTop).toBeGreaterThan(0);
            await expect(
                Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
            ).toBeLessThanOrEqual(3);
            await expect(Number.parseFloat(getComputedStyle(content).paddingBottom)).toBeGreaterThanOrEqual(60);
            await expect(canvas.getByText(/Committed as/)).toBeVisible();
        });

        await expect(canvas.queryByRole("button", { name: "To bottom" })).not.toBeInTheDocument();
    },
};

export const LongConversationVirtualizedWindow: Story = {
    args: {
        items: longVirtualizedItems,
    },
    decorators: [
        (Story) => (
            <div className={styles.frame}>
                <Story />
            </div>
        ),
    ],
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const viewport = requireViewport(canvasElement, "the transcript scroll viewport");

        await waitFor(async () => {
            await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 4);
            await expect(
                Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
            ).toBeLessThanOrEqual(3);
            await expect(canvas.getByText(/Committed as/)).toBeVisible();
            await expect(canvasElement.querySelectorAll("[data-slot='transcript-row']").length).toBeLessThan(40);
        });
        await expect(
            canvas.queryByText("Step 1: check the workspace transcript rules and report the verified output."),
        ).not.toBeInTheDocument();

        viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -300 }));
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
        await waitFor(async () => {
            await expect(
                canvas.getByText("Step 1: check the workspace transcript rules and report the verified output."),
            ).toBeVisible();
            await expect(canvas.queryByText(/Committed as/)).not.toBeInTheDocument();
        });

        viewport.scrollTop = viewport.scrollHeight;
        viewport.dispatchEvent(new Event("scroll"));
        await waitFor(async () => {
            await expect(canvas.getByText(/Committed as/)).toBeVisible();
            await expect(
                Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
            ).toBeLessThanOrEqual(3);
        });
    },
};

export const ScrollUpAndToBottom: Story = {
    args: {
        items: longItems,
    },
    decorators: [
        (Story) => (
            <div className={styles.frame}>
                <Story />
            </div>
        ),
    ],
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const viewport = requireViewport(canvasElement, "the transcript scroll viewport");

        await waitFor(async () => {
            await expect(viewport.scrollTop).toBeGreaterThan(100);
        });

        viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -300 }));
        viewport.scrollTop = 40;
        viewport.dispatchEvent(new Event("scroll"));

        const jumpButton = await canvas.findByRole("button", { name: "To bottom" });
        await waitFor(async () => {
            await expect(jumpButton).toBeVisible();
        });

        await userEvent.click(jumpButton);

        await waitFor(
            async () => {
                await expect(
                    Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
                ).toBeLessThanOrEqual(3);
                await expect(canvas.queryByRole("button", { name: "To bottom" })).not.toBeInTheDocument();
            },
            { timeout: 3000 },
        );

        await expect(document.activeElement).toBe(viewport);
    },
};

const STREAM_CHUNKS = [
    "Streaming chunk 1: starting the container layout verification.",
    "Streaming chunk 2: checking the container-level edge fade.",
    "Streaming chunk 3: keeping a long code block inside the column.",
    "Streaming chunk 4: testing the wheel scroll-up pause.",
    "Streaming chunk 5: testing the smooth To bottom recovery.",
    "Streaming chunk 6: resuming auto-scroll after returning to the bottom.",
] as const;

const STREAM_STARTED_AT_MS = Date.now() - 4_000;

function StreamingTranscriptDemo() {
    const [chunkCount, setChunkCount] = useState(2);
    const [streaming, setStreaming] = useState(true);

    const activeTurn: TranscriptTurnItem = {
        finalReply: STREAM_CHUNKS.slice(0, chunkCount)
            .map((line) => `${line}\n\n${"Detail ".repeat(18).trim()}`)
            .join("\n\n"),
        id: "turn-streaming",
        kind: "turn",
        outcome: streaming ? { kind: "open" } : { kind: "completed" },
        steps: [
            {
                id: "think-stream",
                kind: "thinking",
                redacted: false,
                streaming: false,
                thinking: "Streaming reasoning output while monitoring the auto-follow behaviour.",
            },
            {
                arguments: { path: "packages/web/src/features/session/components/Transcript/Transcript.tsx" },
                argumentsError: null,
                id: "tool-stream",
                images: [],
                kind: "toolCall",
                nestedCalls: null,
                output: "Watching stream",
                preview: { kind: "none" },
                status: streaming ? "running" : "done",
                summary: "Transcript.tsx",
                timing: streaming
                    ? { kind: "since", startedAtMs: STREAM_STARTED_AT_MS }
                    : { durationMs: 2_100, kind: "static" },
                toolKind: "read",
                toolName: "read",
                warnings: [],
            },
        ],
        streaming,
        timing: streaming
            ? { kind: "since", startedAtMs: STREAM_STARTED_AT_MS }
            : { durationMs: 4_000, kind: "static" },
    };

    const items: TranscriptItem[] = [...longItems.slice(0, 6), activeTurn];

    return (
        <div className={styles.streamingShell}>
            <div className={styles.controls}>
                <Button onClick={() => setChunkCount((prev) => prev + 1)} type="button">
                    Append chunk
                </Button>
                <Button onClick={() => setStreaming((prev) => !prev)} type="button" variant="secondary">
                    {streaming ? "Finish stream" : "Resume stream"}
                </Button>
            </div>
            <Transcript
                items={items}
                liveActivity={streaming ? { kind: "working" } : { kind: "idle" }}
                onOpenLink={fn()}
            />
        </div>
    );
}

export const StreamingInteractive: Story = {
    render: () => <StreamingTranscriptDemo />,
};
