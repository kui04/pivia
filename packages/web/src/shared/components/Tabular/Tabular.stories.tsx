import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, within } from "storybook/test";

import { Tabular } from "./Tabular";

const meta = {
    args: {
        children: "1,284",
    },
    argTypes: {
        as: { control: "select", options: ["span", "data", "time"] },
    },
    component: Tabular,
    title: "Components/Tabular",
} satisfies Meta<typeof Tabular>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows counts and a timestamp in semantic tags with tabular figures. */
export const UsageMetrics: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);

        const messages = canvas.getByText("1,284");

        await expect(messages.tagName).toBe("DATA");
        await expect(messages).toHaveAttribute("value", "1284");
        await expect(getComputedStyle(messages).fontFeatureSettings).toContain("tnum");
        await expect(getComputedStyle(messages).fontVariantNumeric).toBe("tabular-nums");

        const tokens = canvas.getByText("45,210");

        await expect(tokens.tagName).toBe("DATA");
        await expect(tokens).toHaveAttribute("value", "45210");
        await expect(getComputedStyle(tokens).fontVariantNumeric).toBe("tabular-nums");

        const cost = canvas.getByText("$0.42");

        await expect(cost.tagName).toBe("SPAN");
        await expect(getComputedStyle(cost).fontVariantNumeric).toBe("tabular-nums");

        const updated = canvas.getByText("09:30");

        await expect(updated.tagName).toBe("TIME");
        await expect(updated).toHaveAttribute("datetime", "2026-02-14T09:30:00Z");
        await expect(getComputedStyle(updated).fontVariantNumeric).toBe("tabular-nums");
    },
    render: () => (
        <dl
            style={{
                display: "grid",
                gap: "var(--space-8) var(--space-24)",
                gridTemplateColumns: "1fr auto",
                margin: 0,
                maxWidth: "20rem",
            }}
        >
            <dt>Messages</dt>
            <dd style={{ margin: 0, textAlign: "right" }}>
                <Tabular as="data" value="1284">
                    1,284
                </Tabular>
            </dd>
            <dt>Tokens</dt>
            <dd style={{ margin: 0, textAlign: "right" }}>
                <Tabular as="data" value="45210">
                    45,210
                </Tabular>
            </dd>
            <dt>Cost</dt>
            <dd style={{ margin: 0, textAlign: "right" }}>
                <Tabular>$0.42</Tabular>
            </dd>
            <dt>Updated</dt>
            <dd style={{ margin: 0, textAlign: "right" }}>
                <Tabular as="time" dateTime="2026-02-14T09:30:00Z">
                    09:30
                </Tabular>
            </dd>
        </dl>
    ),
};
