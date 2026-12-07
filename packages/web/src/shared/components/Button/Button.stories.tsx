import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, userEvent, within } from "storybook/test";

import { Button } from "./Button";

const onClick = fn();

const meta = {
    args: {
        children: "Connect",
        onClick,
    },
    argTypes: {
        disabled: { control: "boolean" },
        onClick: { control: false },
        radius: { control: "select", options: ["none", "extra-small", "small", "medium", "large", "full"] },
        size: { control: "select", options: ["md", "lg"] },
        variant: { control: "select", options: ["primary", "secondary", "ghost"] },
    },
    component: Button,
    title: "Components/Button",
} satisfies Meta<typeof Button>;

export default meta;

type Story = StoryObj<typeof meta>;

const row = { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "var(--space-12)" } as const;

/** Shows every emphasis, size and corner preset, and the disabled state. */
export const Variants: Story = {
    play: async ({ canvasElement }) => {
        onClick.mockClear();

        const canvas = within(canvasElement);
        const primary = canvas.getByRole("button", { name: "Primary" });

        await expect(primary).toHaveAttribute("data-variant", "primary");
        await userEvent.click(primary);
        await expect(onClick).toHaveBeenCalledTimes(1);

        const disabled = canvas.getByRole("button", { name: "Disabled" });
        await expect(disabled).toBeDisabled();
        await userEvent.click(disabled);
        await expect(onClick).toHaveBeenCalledTimes(1);
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-12)", justifyItems: "start" }}>
            <div style={row}>
                <Button onClick={onClick}>Primary</Button>
                <Button onClick={onClick} variant="secondary">
                    Secondary
                </Button>
                <Button onClick={onClick} variant="ghost">
                    Ghost
                </Button>
            </div>
            <div style={row}>
                <Button onClick={onClick} size="md">
                    Medium
                </Button>
                <Button onClick={onClick} size="lg">
                    Large
                </Button>
            </div>
            <div style={row}>
                <Button onClick={onClick} radius="none">
                    None
                </Button>
                <Button onClick={onClick} radius="extra-small">
                    Extra small
                </Button>
                <Button onClick={onClick} radius="small">
                    Small
                </Button>
                <Button onClick={onClick} radius="medium">
                    Medium
                </Button>
                <Button onClick={onClick} radius="large">
                    Large
                </Button>
                <Button onClick={onClick} radius="full">
                    Full
                </Button>
                <Button disabled onClick={onClick}>
                    Disabled
                </Button>
            </div>
        </div>
    ),
};
