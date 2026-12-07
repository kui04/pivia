import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect } from "storybook/test";

import { LoadingIndicator, type LoadingIndicatorKind, type LoadingIndicatorStatus } from "./LoadingIndicator";

const KINDS: readonly { kind: LoadingIndicatorKind; name: string }[] = [
    { kind: "working", name: "working" },
    { kind: "thinking", name: "thinking" },
    { kind: "codemode", name: "codemode" },
    { kind: "bash", name: "bash" },
    { kind: "tool", name: "tool" },
    { kind: "read", name: "read" },
    { kind: "assistant", name: "assistant" },
    { kind: "write", name: "write" },
    { kind: "edit", name: "edit" },
    { kind: "grep", name: "grep" },
    { kind: "ls", name: "ls" },
    { kind: "find", name: "find" },
    { kind: "refresh", name: "refresh" },
    { kind: "connect", name: "connect" },
    { kind: "mcp", name: "mcp" },
    { kind: "group", name: "group" },
];

const STATUSES: readonly { label: string; status: LoadingIndicatorStatus }[] = [
    { label: "loading", status: "loading" },
    { label: "done", status: "done" },
    { label: "error", status: "error" },
];

const SIZES = [14, 16, 20, 24, 32, 44] as const;

function requireElement(root: ParentNode, selector: string): HTMLElement {
    const element = root.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Missing ${selector}`);
    }
    return element;
}

function requireSvg(root: ParentNode, selector: string): SVGSVGElement {
    const element = root.querySelector(selector);
    if (!(element instanceof SVGSVGElement)) {
        throw new Error(`Missing ${selector}`);
    }
    return element;
}

const meta = {
    args: {
        kind: "working",
        size: 20,
        speed: "normal",
        status: "loading",
    },
    argTypes: {
        kind: {
            control: "select",
            options: KINDS.map((item) => item.kind),
        },
        label: { control: "text" },
        size: { control: "number" },
        speed: { control: "select", options: ["slow", "normal", "fast"] },
        status: { control: "select", options: STATUSES.map((item) => item.status) },
    },
    component: LoadingIndicator,
    title: "Components/LoadingIndicator",
} satisfies Meta<typeof LoadingIndicator>;

export default meta;

type Story = StoryObj<typeof meta>;

/** One glyph driven by the controls. */
export const Playground: Story = {
    args: { size: 48 },
};

/**
 * Every kind in all three states. Loading animates, done and error stand still,
 * and error paints the glyph in the error color.
 */
export const AllKinds: Story = {
    play: async ({ canvasElement }) => {
        const icons = [...canvasElement.querySelectorAll("svg[data-kind]")];

        await expect(icons.length).toBe(KINDS.length * STATUSES.length);

        for (const icon of icons) {
            const status = icon.getAttribute("data-status");
            const animations = icon.getAnimations({ subtree: true });

            await expect(icon).toHaveAttribute("aria-label");
            await expect(icon).toHaveAttribute("role", status === "loading" ? "status" : "img");
            await expect(animations.length > 0).toBe(status === "loading");
        }

        const doneIcon = requireSvg(canvasElement, "[data-kind='working'][data-status='done']");
        const errorIcon = requireSvg(canvasElement, "[data-kind='working'][data-status='error']");
        const errorProbe = requireElement(canvasElement, "[data-testid='error-probe']");

        await expect(getComputedStyle(errorIcon).color).toBe(getComputedStyle(errorProbe).color);
        await expect(getComputedStyle(errorIcon).color).not.toBe(getComputedStyle(doneIcon).color);

        const connectError = requireSvg(canvasElement, "[data-kind='connect'][data-status='error']");
        const connectDone = requireSvg(canvasElement, "[data-kind='connect'][data-status='done']");

        await expect(connectError.innerHTML).not.toBe(connectDone.innerHTML);
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-16)" }}>
            <div
                style={{
                    alignItems: "center",
                    display: "grid",
                    gap: "var(--space-12)",
                    gridTemplateColumns: "8rem repeat(3, 3rem)",
                }}
            >
                <span />
                {STATUSES.map((item) => (
                    <span
                        key={item.status}
                        style={{
                            color: "var(--color-on-surface-variant)",
                            fontFamily: "var(--font-mono)",
                            fontSize: "var(--type-caption-size)",
                        }}
                    >
                        {item.label}
                    </span>
                ))}
                {KINDS.map((item) => (
                    <div key={item.kind} style={{ display: "contents" }}>
                        <span
                            style={{
                                color: "var(--color-on-surface-variant)",
                                fontFamily: "var(--font-mono)",
                                fontSize: "var(--type-caption-size)",
                            }}
                        >
                            {item.name}
                        </span>
                        {STATUSES.map((state) => (
                            <LoadingIndicator key={state.status} kind={item.kind} size={32} status={state.status} />
                        ))}
                    </div>
                ))}
            </div>
            <span
                aria-hidden="true"
                data-testid="error-probe"
                style={{ color: "var(--color-activity-error)", display: "none" }}
            />
        </div>
    ),
};

/** The same glyph from 14 px to 44 px; the stroke scales with the box. */
export const Sizes: Story = {
    play: async ({ canvasElement }) => {
        for (const size of SIZES) {
            const icon = requireSvg(canvasElement, `[data-size='${size}'] svg`);

            await expect(Math.round(icon.getBoundingClientRect().width)).toBe(size);
            await expect(Math.round(icon.getBoundingClientRect().height)).toBe(size);
        }
    },
    render: () => (
        <div style={{ alignItems: "center", display: "flex", gap: "var(--space-24)" }}>
            {SIZES.map((size) => (
                <div
                    data-size={size}
                    key={size}
                    style={{ display: "grid", gap: "var(--space-8)", justifyItems: "center" }}
                >
                    <LoadingIndicator kind="thinking" size={size} />
                    <span
                        style={{
                            color: "var(--color-on-surface-variant)",
                            fontFamily: "var(--font-mono)",
                            fontSize: "var(--type-caption-size)",
                        }}
                    >
                        {size}
                    </span>
                </div>
            ))}
        </div>
    ),
};
