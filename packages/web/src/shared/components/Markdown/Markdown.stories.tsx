import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactElement } from "react";

import { useEffect, useRef, useState } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Markdown } from "./Markdown";

const transcript = [
    "# Markdown in chat",
    "",
    "The renderer handles **bold**, *italic*, ~~struck~~, `inline code` and [links](https://example.com/docs).",
    "",
    "## Lists",
    "",
    "- A tight item",
    "- An item with `code`",
    "",
    "1. First",
    "2. Second",
    "",
    "- [x] Done",
    "- [ ] Open",
    "",
    "> A quote that spans",
    "> two lines.",
    "",
    "## Table",
    "",
    "| Name | Count | Note |",
    "| :--- | ---: | :---: |",
    "| alpha | 1 | first |",
    "| beta | 22 | second |",
    "",
    "## Code",
    "",
    "```ts",
    "export function greet(name: string): string {",
    '    return "hello " + name;',
    "}",
    "```",
    "",
    "## Math",
    "",
    "Inline math such as $E = mc^2$ sits in the line.",
    "",
    "$$",
    "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
    "$$",
    "",
    "## Money",
    "",
    "It costs $5 and $10 today.",
    "",
    "## Links",
    "",
    "Read [the docs](https://example.com/docs) or the [unsafe](javascript:alert) link.",
    "",
    "A [mail](mailto:dev@example.com) link and a [note](#note) fragment.",
    "",
    "## Media",
    "",
    '![A diagram](/image-fixture.svg "The fixture")',
    "",
    "Text after the image.",
    "",
    "[![Linked image](/image-fixture.svg)](https://example.com/image)",
    "",
    "## Footnote",
    "",
    "A claim with a footnote.[^1]",
    "",
    "[^1]: The note the claim points to.",
].join("\n");

// Reference-free so the whole stream stays on the block-wise path. A footnote or a
// reference definition would switch the message to one document and hide the path
// this story exists to exercise.
const streamingAnswer = Array.from({ length: 24 }, (_, index) => {
    const number = index + 1;

    return [
        `## Section ${number}`,
        "",
        `Paragraph ${number} with **bold**, \`code\` and a [link](https://example.com/${number}).`,
        "",
        "- one",
        "- two",
        "",
        "```ts",
        `const value${number} = ${number};`,
        "```",
    ].join("\n");
}).join("\n\n");

const opened: string[] = [];

/** Fails the story at the missing element instead of at a null dereference. */
function requireElement<T extends Element>(element: null | T | undefined, name: string): T {
    if (element == null) {
        throw new Error(`Missing ${name}`);
    }
    return element;
}

/** Streams the answer as small chunks so the block planner runs on every frame. */
function StreamingDemo(): ReactElement {
    const [state, setState] = useState<{ content: string; streaming: boolean }>({ content: "", streaming: false });
    const timer = useRef<null | number>(null);

    useEffect(
        () => () => {
            if (timer.current !== null) {
                window.clearInterval(timer.current);
            }
        },
        [],
    );

    const start = (): void => {
        if (timer.current !== null) {
            window.clearInterval(timer.current);
        }
        setState({ content: "", streaming: true });

        let index = 0;
        timer.current = window.setInterval(() => {
            index = Math.min(index + 32, streamingAnswer.length);
            const done = index >= streamingAnswer.length;

            setState({ content: streamingAnswer.slice(0, index), streaming: !done });

            if (done && timer.current !== null) {
                window.clearInterval(timer.current);
                timer.current = null;
            }
        }, 16);
    };

    return (
        <div>
            <Button onClick={start} type="button">
                Start stream
            </Button>
            <div data-testid="markdown-streaming">
                <Markdown content={state.content} streaming={state.streaming} />
            </div>
            <div data-testid="markdown-control" hidden>
                <Markdown content={streamingAnswer} />
            </div>
        </div>
    );
}

const meta = {
    args: {
        content: transcript,
        onOpenLink: (href: string) => opened.push(href),
    },
    component: Markdown,
    title: "Components/Markdown",
} satisfies Meta<typeof Markdown>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Reads the transcript structure, currency, links, images and footnotes. */
export const Transcript: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);

        await expect(canvas.getByRole("heading", { level: 1, name: "Markdown in chat" })).toBeInTheDocument();
        await expect(canvas.getByRole("link", { name: "links" })).toHaveAttribute("href", "https://example.com/docs");
        await expect(canvas.getByRole("checkbox", { name: "Done" })).toBeChecked();
        await expect(canvas.getByRole("checkbox", { name: "Open" })).not.toBeChecked();
        await expect(canvas.getByRole("table")).toBeInTheDocument();

        const money = requireElement(
            [...canvasElement.querySelectorAll("p")].find((paragraph) => paragraph.textContent.includes("It costs")),
            "the money paragraph",
        );
        await expect(money).toHaveTextContent("It costs $5 and $10 today.");
        await expect(money.querySelector(".katex")).toBeNull();

        // Highlighting is async: the plain text must be replaced by Shiki spans.
        await waitFor(
            () => expect(canvasElement.querySelector("[data-slot='code-block'] span[style*='--shiki']")).not.toBeNull(),
            { timeout: 5000 },
        );

        // A footnote reference scrolls and focuses its note without writing the
        // fragment into the URL, which the hash router would read as a route.
        const note = requireElement(canvasElement.querySelector<HTMLElement>("[data-footnotes] li[id]"), "the note");
        const reference = requireElement(
            canvasElement.querySelector<HTMLAnchorElement>(`a[href="#${note.id}"]`),
            "the note reference",
        );
        const hash = window.location.hash;

        await userEvent.click(reference);
        await expect(window.location.hash).toBe(hash);
        await waitFor(() => expect(note).toHaveFocus(), { timeout: 3000 });

        // A fragment without a target still must not reach the URL.
        await userEvent.click(canvas.getByRole("link", { name: "note" }));
        await expect(window.location.hash).toBe(hash);

        // An image opens the viewer; an image inside a link keeps the link valid.
        const linked = canvas.getByRole("link", { name: "Linked image" });
        await expect(linked.querySelector("button")).toBeNull();
        await expect(linked.querySelector("img")).not.toBeNull();

        const trigger = canvas.getByRole("button", { name: "View image: A diagram" });
        await userEvent.click(trigger);

        const dialog = await screen.findByRole("dialog", { name: "Image viewer" });
        await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());

        // react-markdown clears an unsafe scheme, so the text stays without a link;
        // the external link reaches the host handler.
        await expect(canvas.queryByRole("link", { name: "unsafe" })).toBeNull();
        opened.length = 0;
        await userEvent.click(canvas.getByRole("link", { name: "the docs" }));
        await expect(opened).toEqual(["https://example.com/docs"]);
    },
};

/** Streams a long answer and compares the finished block tree with one document. */
export const Streaming: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const streamingRoot = requireElement(
            canvasElement.querySelector("[data-testid='markdown-streaming'] [data-slot='markdown']"),
            "the streaming markdown root",
        );

        await userEvent.click(canvas.getByRole("button", { name: "Start stream" }));
        await expect(streamingRoot).toHaveAttribute("data-streaming", "true");

        await waitFor(
            () =>
                expect(canvasElement.querySelector("[data-testid='markdown-streaming']")).toHaveTextContent(
                    "Section 24",
                ),
            { timeout: 20000 },
        );
        await waitFor(() => expect(streamingRoot).not.toHaveAttribute("data-streaming"), { timeout: 20000 });

        await waitFor(
            () => expect(streamingRoot.querySelector("[data-slot='code-block'] span[style*='--shiki']")).not.toBeNull(),
            { timeout: 5000 },
        );

        // The finished message keeps its block tree; that tree must render the same
        // structure and text as the single-document render of the same source.
        const controlRoot = requireElement(
            canvasElement.querySelector("[data-testid='markdown-control'] [data-slot='markdown']"),
            "the control markdown root",
        );
        const outline = (element: Element): string[] =>
            [...element.children].map((child) => `${child.tagName}.${child.getAttribute("data-slot") ?? ""}`);

        await waitFor(() => expect(outline(streamingRoot)).toEqual(outline(controlRoot)));

        const text = (element: Element): string => element.textContent.replace(/\s+/g, "");
        await expect(text(streamingRoot)).toBe(text(controlRoot));
    },
    render: () => <StreamingDemo />,
};
