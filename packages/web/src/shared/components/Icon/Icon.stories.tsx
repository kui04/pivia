import type { Meta, StoryObj } from "@storybook/react-vite";

import { Bell, Search, Settings, User } from "lucide-react";
import { expect } from "storybook/test";

import { Icon } from "./Icon";

const presets = [
    { box: 16, glyph: 12, id: "icon-sm", name: "Small", size: "sm" },
    { box: 16, glyph: 16, id: "icon-no-container", name: "No container", size: "no-container" },
    { box: 24, glyph: 16, id: "icon-md", name: "Medium", size: "md" },
    { box: 32, glyph: 20, id: "icon-lg", name: "Large", size: "lg" },
    { box: 40, glyph: 24, id: "icon-xl", name: "Extra large", size: "xl" },
] as const;

function readGlyphWidth(icon: HTMLElement): number {
    const svg = icon.querySelector("svg");
    if (!(svg instanceof SVGElement)) {
        throw new Error("Missing icon glyph");
    }
    return Math.round(Number.parseFloat(getComputedStyle(svg).width));
}

function requireElement(element: Element | null, name: string): HTMLElement {
    if (!(element instanceof HTMLElement)) {
        throw new Error(`Missing ${name}`);
    }
    return element;
}

const meta = {
    args: {
        children: <Settings />,
        size: "md",
    },
    argTypes: {
        boxSize: { control: "number" },
        children: { control: false },
        glyphSize: { control: "number" },
        padding: { control: "number" },
        size: { control: "select", options: ["sm", "no-container", "md", "lg", "xl"] },
    },
    component: Icon,
    title: "Components/Icon",
} satisfies Meta<typeof Icon>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows every preset box plus the glyph, padding and fixed-box overrides. */
export const GlyphScale: Story = {
    play: async ({ canvasElement }) => {
        for (const preset of presets) {
            const icon = requireElement(canvasElement.querySelector(`#${preset.id}`), preset.name);

            await expect(icon).toHaveAttribute("aria-hidden", "true");
            await expect(Math.round(icon.getBoundingClientRect().width)).toBe(preset.box);
            await expect(Math.round(icon.getBoundingClientRect().height)).toBe(preset.box);
            await expect(readGlyphWidth(icon)).toBe(preset.glyph);
        }

        const glyphSize = requireElement(canvasElement.querySelector("#icon-glyph-size"), "glyph-size icon");
        const padding = requireElement(canvasElement.querySelector("#icon-padding"), "padding icon");
        const boxSize = requireElement(canvasElement.querySelector("#icon-box-size"), "box-size icon");

        await expect(Math.round(glyphSize.getBoundingClientRect().width)).toBe(36);
        await expect(readGlyphWidth(glyphSize)).toBe(28);

        await expect(Math.round(padding.getBoundingClientRect().width)).toBe(36);
        await expect(readGlyphWidth(padding)).toBe(16);

        await expect(Math.round(boxSize.getBoundingClientRect().width)).toBe(48);
        await expect(readGlyphWidth(boxSize)).toBe(32);
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-24)" }}>
            <div style={{ alignItems: "end", display: "flex", gap: "var(--space-24)" }}>
                {presets.map((preset) => (
                    <div key={preset.id} style={{ display: "grid", gap: "var(--space-8)", justifyItems: "center" }}>
                        <Icon id={preset.id} size={preset.size}>
                            <Settings />
                        </Icon>
                        <span style={{ fontSize: "var(--type-caption-size)" }}>{preset.name}</span>
                    </div>
                ))}
            </div>
            <div style={{ alignItems: "end", display: "flex", gap: "var(--space-24)" }}>
                <div style={{ display: "grid", gap: "var(--space-8)", justifyItems: "center" }}>
                    <Icon glyphSize={28} id="icon-glyph-size">
                        <Search />
                    </Icon>
                    <span style={{ fontSize: "var(--type-caption-size)" }}>Glyph 28</span>
                </div>
                <div style={{ display: "grid", gap: "var(--space-8)", justifyItems: "center" }}>
                    <Icon id="icon-padding" padding={10}>
                        <Bell />
                    </Icon>
                    <span style={{ fontSize: "var(--type-caption-size)" }}>Padding 10</span>
                </div>
                <div style={{ display: "grid", gap: "var(--space-8)", justifyItems: "center" }}>
                    <Icon boxSize={48} glyphSize={32} id="icon-box-size">
                        <User />
                    </Icon>
                    <span style={{ fontSize: "var(--type-caption-size)" }}>Box 48</span>
                </div>
            </div>
        </div>
    ),
};
