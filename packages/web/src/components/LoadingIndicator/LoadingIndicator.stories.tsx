import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, within } from "storybook/test";

import { LoadingIndicator } from "./LoadingIndicator";

const meta = {
    args: {
        label: "Loading",
    },
    argTypes: {
        label: { control: "text" },
        size: { control: "select", options: ["sm", "no-container", "md", "lg", "xl"] },
    },
    component: LoadingIndicator,
    title: "Components/LoadingIndicator",
} satisfies Meta<typeof LoadingIndicator>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows every size, the labelled-by form and the reduced-motion arc. */
export const Sizes: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const sizes = [
            { box: 16, glyph: 12, name: "Small" },
            { box: 16, glyph: 16, name: "No container" },
            { box: 24, glyph: 16, name: "Medium" },
            { box: 32, glyph: 20, name: "Large" },
            { box: 40, glyph: 24, name: "Extra large" },
        ];

        for (const { box, glyph, name } of sizes) {
            const indicator = canvas.getByRole("progressbar", { name });
            const svg = indicator.querySelector("svg");

            await expect(Math.round(indicator.getBoundingClientRect().width)).toBe(box);
            await expect(Math.round(indicator.getBoundingClientRect().height)).toBe(box);
            await expect(svg).not.toBeNull();
            if (svg !== null) {
                await expect(Math.round(Number.parseFloat(getComputedStyle(svg).width))).toBe(glyph);
                await expect(Math.round(Number.parseFloat(getComputedStyle(svg).height))).toBe(glyph);
            }
            await expect(indicator).toHaveAttribute("aria-valuetext", "indeterminate progress");
        }

        const labelled = canvas.getByRole("progressbar", { name: "Saving changes" });

        await expect(labelled).toHaveAttribute("aria-labelledby", "loading-projects-label");
        await expect(labelled).not.toHaveAttribute("aria-label");

        const medium = canvas.getByRole("progressbar", { name: "Medium" });
        const arc = medium.querySelector("svg g circle");

        await expect(arc).not.toBeNull();
        if (arc !== null) {
            const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            await expect(arc.getAnimations().length).toBe(reducedMotion ? 0 : 1);
        }
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-16)" }}>
            <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: "var(--space-16)" }}>
                <LoadingIndicator label="Small" size="sm" />
                <LoadingIndicator label="No container" size="no-container" />
                <LoadingIndicator label="Medium" size="md" />
                <LoadingIndicator label="Large" size="lg" />
                <LoadingIndicator label="Extra large" size="xl" />
            </div>
            <div>
                <span id="loading-projects-label">Saving changes</span>
                <LoadingIndicator aria-labelledby="loading-projects-label" />
            </div>
        </div>
    ),
};
