import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, userEvent, waitFor, within } from "storybook/test";

import { CodeBlock } from "./CodeBlock";

const greeting = `export function greet(name: string): string {
  return \`hello \${name}\`;
}`;

const diff = `--- a/greet.ts
+++ b/greet.ts
@@ -1,3 +1,3 @@
 export function greet(name: string): string {
-  return "hello";
+  return \`hello \${name}\`;
 }
`;

const longLine = `const endpoint = "https://example.com/api/v1/records?filter=status%3Dactive&sort=createdAt%3Adesc&page=1";`;

function requireElement(element: Element | null, name: string): HTMLElement {
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Missing ${name}`);
    }
    return element;
}

function requireTestId(canvasElement: HTMLElement, testId: string): HTMLElement {
    return requireElement(canvasElement.querySelector(`[data-testid='${testId}']`), testId);
}

async function waitForOpacity(element: HTMLElement, opacity: string): Promise<void> {
    await waitFor(() => {
        if (getComputedStyle(element).opacity !== opacity) {
            throw new Error(`Expected the floating toolbar opacity to be ${opacity}`);
        }
    });
}

const meta = {
    args: {
        code: greeting,
        language: "ts",
    },
    component: CodeBlock,
    title: "Components/CodeBlock",
} satisfies Meta<typeof CodeBlock>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Compares highlighted code, a diff, a streaming block and the wrap toggle. */
export const ReviewDiff: Story = {
    play: async ({ canvasElement }) => {
        const highlighted = requireTestId(canvasElement, "codeblock-highlighted");
        const diffBlock = requireTestId(canvasElement, "codeblock-diff");
        const streamingBlock = requireTestId(canvasElement, "codeblock-streaming");
        const wrappedBlock = requireTestId(canvasElement, "codeblock-wrapped");

        const highlightedPre = requireElement(highlighted.querySelector("pre"), "highlighted pre");
        const highlightedCode = requireElement(highlighted.querySelector("pre code"), "highlighted code");

        await expect(within(highlighted).getByText("ts")).toHaveTextContent("ts");
        await expect(within(highlighted).getByRole("button", { name: "Copy code" })).toBeInTheDocument();

        // Highlighting is async: the plain text must be replaced by Shiki spans.
        await waitFor(
            () => {
                if (highlightedCode.querySelector("span[style*='--shiki-dark']") === null) {
                    throw new Error("Shiki tokens have not rendered yet");
                }
            },
            { timeout: 5000 },
        );

        const markers = [...diffBlock.querySelectorAll("[data-slot='code-block-marker']")]
            .map((marker) => marker.textContent)
            .filter((marker) => marker !== "");
        await expect(markers).toEqual(["-", "+"]);
        await expect(diffBlock.querySelectorAll("[data-variant='removed']")).toHaveLength(1);
        await expect(diffBlock.querySelectorAll("[data-variant='added']")).toHaveLength(1);

        // Streaming keeps the source plain even after the engine is ready.
        const streamingCode = requireElement(streamingBlock.querySelector("pre code"), "streaming code");
        await expect(streamingCode.querySelector("span[style*='--shiki']")).toBeNull();

        await expect(requireElement(wrappedBlock.querySelector("pre"), "wrapped pre")).toHaveAttribute("data-wrap");
        await expect(highlightedPre).not.toHaveAttribute("data-wrap");

        // A block without a language has no header, keeps the source plain, and floats the
        // two controls over the code.
        const plainBlock = requireTestId(canvasElement, "codeblock-plain");
        const floatingToolbar = requireElement(
            plainBlock.querySelector("[data-slot='code-block-floating-toolbar']"),
            "floating toolbar",
        );

        await expect(plainBlock.querySelector("[data-slot='code-block-language']")).toBeNull();
        await expect(within(plainBlock).getByRole("group", { name: "Code" })).toBeInTheDocument();
        await expect(within(plainBlock).getByRole("button", { name: "Wrap lines" })).toBeInTheDocument();
        await expect(within(plainBlock).getByRole("button", { name: "Copy code" })).toBeInTheDocument();
        await expect(
            plainBlock.querySelector("[data-slot='code-block-line-content'] span[style*='--shiki']"),
        ).toBeNull();

        const plainWrapButton = within(plainBlock).getByRole("button", { name: "Wrap lines" });
        await expect(getComputedStyle(floatingToolbar).opacity).toBe("0.6");
        plainWrapButton.focus();
        await waitForOpacity(floatingToolbar, "1");
        plainWrapButton.blur();
        await waitForOpacity(floatingToolbar, "0.6");

        await userEvent.click(within(highlighted).getByRole("button", { name: "Wrap lines" }));
        await expect(highlightedPre).toHaveAttribute("data-wrap");
        await expect(within(highlighted).getByRole("button", { name: "Wrap lines" })).toHaveAttribute(
            "aria-pressed",
            "true",
        );
    },
    render: () => (
        <div style={{ display: "grid", gap: 16, maxWidth: 760, padding: 16 }}>
            <div data-testid="codeblock-highlighted">
                <CodeBlock code={greeting} language="ts" lineNumbers />
            </div>
            <div data-testid="codeblock-diff">
                <CodeBlock code={diff} language="diff" />
            </div>
            <div data-testid="codeblock-streaming">
                <CodeBlock code={greeting} language="ts" streaming />
            </div>
            <div data-testid="codeblock-wrapped">
                <CodeBlock code={longLine} defaultWrap language="ts" />
            </div>
            <div data-testid="codeblock-plain">
                <CodeBlock code={greeting} />
            </div>
        </div>
    ),
};
