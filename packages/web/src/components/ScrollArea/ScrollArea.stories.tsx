import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactElement } from "react";

import { expect, userEvent, waitFor, within } from "storybook/test";

import { ScrollArea } from "./ScrollArea";

const messages = Array.from(
    { length: 24 },
    (_, index) => `Message ${index + 1}: the transcript keeps its scroll position while tokens stream in.`,
);

const command =
    "$ pnpm --filter @pivia/web test:storybook --project=storybook --reporter=verbose --no-file-parallelism";

function requireElement(element: Element | null, name: string): HTMLElement {
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Missing ${name}`);
    }
    return element;
}

function TranscriptContent({ withAction = false }: { withAction?: boolean }): ReactElement {
    return (
        <div
            style={{
                display: "grid",
                gap: "var(--space-8)",
                minWidth: "100%",
                padding: "var(--space-12)",
                width: "max-content",
            }}
        >
            {messages.map((message) => (
                <p key={message} style={{ margin: 0, whiteSpace: "nowrap" }}>
                    {message}
                </p>
            ))}
            {withAction ? (
                <button style={{ justifySelf: "start" }} type="button">
                    Copy transcript
                </button>
            ) : null}
            <pre style={{ margin: 0 }}>{command}</pre>
        </div>
    );
}

const frame = {
    border: "var(--border-width) solid var(--color-outline-variant)",
    borderRadius: "var(--shape-corner-small)",
    overflow: "hidden",
    width: "min(36rem, 100%)",
} as const;

const meta = {
    args: {
        children: null,
        label: "Transcript",
    },
    argTypes: {
        children: { control: false },
        label: { control: "text" },
    },
    component: ScrollArea,
    title: "Components/ScrollArea",
} satisfies Meta<typeof ScrollArea>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Scrolls a long transcript, then compares the default and the keyboard-scrollable variants. */
export const LongTranscript: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const viewport = canvas.getByRole("group", { name: "Transcript" });
        const pageViewport = canvas.getByRole("region", { name: "Page transcript" });

        await expect(viewport).toHaveAttribute("tabindex", "-1");
        await expect(pageViewport).toHaveAttribute("tabindex", "0");
        await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
        await expect(viewport.scrollWidth).toBeGreaterThan(viewport.clientWidth);

        const vertical = requireElement(
            canvasElement.querySelector('[data-slot="scroll-area-scrollbar"][data-orientation="vertical"]'),
            "vertical scrollbar",
        );
        const horizontal = requireElement(
            canvasElement.querySelector('[data-slot="scroll-area-scrollbar"][data-orientation="horizontal"]'),
            "horizontal scrollbar",
        );

        // The horizontal bar is the persistent cue; the vertical bar waits for hover or scrolling.
        await expect(getComputedStyle(horizontal).opacity).toBe("1");
        await expect(getComputedStyle(vertical).opacity).toBe("0");

        await userEvent.hover(viewport);
        await waitFor(() => expect(getComputedStyle(vertical).opacity).toBe("1"));

        viewport.scrollTop = 120;
        viewport.scrollLeft = 80;
        await expect(viewport.scrollTop).toBeGreaterThan(0);
        await expect(viewport.scrollLeft).toBeGreaterThan(0);

        viewport.scrollTop = 0;
        viewport.scrollLeft = 0;
        await userEvent.unhover(viewport);
        await waitFor(() => expect(getComputedStyle(vertical).opacity).toBe("0"));

        // The default container is programmatically focusable but draws no ring.
        viewport.focus();
        await expect(document.activeElement).toBe(viewport);
        await expect(getComputedStyle(viewport).outlineStyle).toBe("none");
        viewport.blur();

        // The opted-in page scroller keeps the native ring.
        pageViewport.focus();
        await expect(document.activeElement).toBe(pageViewport);
        await expect(getComputedStyle(pageViewport).outlineStyle).toBe("auto");
        pageViewport.blur();
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-16)" }}>
            <ScrollArea label="Transcript" style={{ ...frame, height: "18rem" }}>
                <TranscriptContent withAction />
            </ScrollArea>
            <ScrollArea label="Page transcript" landmark style={{ ...frame, height: "10rem" }} viewportTabIndex={0}>
                <TranscriptContent />
            </ScrollArea>
        </div>
    ),
};
