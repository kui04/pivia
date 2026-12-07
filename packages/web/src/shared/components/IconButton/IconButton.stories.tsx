import type { Meta, StoryObj } from "@storybook/react-vite";

import { Bookmark, Copy, Plus, Search } from "lucide-react";
import { type ReactElement, useState } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { IconButton } from "./IconButton";

function ToggleIconButton(): ReactElement {
    const [pressed, setPressed] = useState(false);

    return (
        <IconButton
            aria-pressed={pressed}
            label="Bookmark session"
            onClick={() => {
                setPressed((current) => !current);
            }}
        >
            <Bookmark />
        </IconButton>
    );
}

const meta = {
    args: {
        children: <Copy />,
        label: "Copy code",
    },
    argTypes: {
        children: { control: false },
        label: { control: "text" },
        radius: { control: "select", options: ["none", "extra-small", "small", "medium", "large", "full"] },
        size: { control: "select", options: ["sm", "no-container", "md", "lg", "xl"] },
    },
    component: IconButton,
    title: "Components/IconButton",
} satisfies Meta<typeof IconButton>;

export default meta;

type Story = StoryObj<typeof meta>;

const row = { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "var(--space-12)" } as const;

/** Shows every icon size and corner preset, one toggle, one disabled action and the tooltip. */
export const Gallery: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const copy = canvas.getByRole("button", { name: "Copy code" });

        await expect(copy).toHaveAttribute("aria-label", "Copy code");

        await userEvent.hover(copy);
        await waitFor(() => expect(screen.getByText("Copy code")).toBeInTheDocument(), { timeout: 3000 });
        await userEvent.unhover(copy);
        await waitFor(() => expect(screen.queryByText("Copy code")).not.toBeInTheDocument(), { timeout: 3000 });

        const bookmark = canvas.getByRole("button", { name: "Bookmark session" });
        await expect(bookmark).toHaveAttribute("aria-pressed", "false");
        await userEvent.click(bookmark);
        await expect(bookmark).toHaveAttribute("aria-pressed", "true");

        const disabled = canvas.getByRole("button", { name: "Disabled action" });
        await expect(disabled).toHaveAttribute("data-disabled");
        await userEvent.click(disabled);
        await expect(disabled).toHaveAttribute("data-disabled");
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-12)", justifyItems: "start" }}>
            <div style={row}>
                <IconButton label="Small" size="sm">
                    <Plus />
                </IconButton>
                <IconButton label="No container" size="no-container">
                    <Plus />
                </IconButton>
                <IconButton label="Medium" size="md">
                    <Plus />
                </IconButton>
                <IconButton label="Large" size="lg">
                    <Plus />
                </IconButton>
                <IconButton label="Extra large" size="xl">
                    <Plus />
                </IconButton>
            </div>
            <div style={row}>
                <IconButton label="No radius" radius="none">
                    <Search />
                </IconButton>
                <IconButton label="Extra small radius" radius="extra-small">
                    <Search />
                </IconButton>
                <IconButton label="Small radius" radius="small">
                    <Search />
                </IconButton>
                <IconButton label="Medium radius" radius="medium">
                    <Search />
                </IconButton>
                <IconButton label="Full radius" radius="full">
                    <Search />
                </IconButton>
            </div>
            <div style={row}>
                <IconButton label="Copy code">
                    <Copy />
                </IconButton>
                <ToggleIconButton />
                <IconButton disabled label="Disabled action">
                    <Copy />
                </IconButton>
            </div>
        </div>
    ),
};
