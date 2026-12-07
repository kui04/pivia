import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Input } from "../Input";
import { Drawer } from "./Drawer";

function DrawerDemo(): ReactElement {
    const [open, setOpen] = useState(false);

    return (
        <>
            <Button
                onClick={() => {
                    setOpen(true);
                }}
                type="button"
                variant="secondary"
            >
                Open drawer
            </Button>
            <Drawer label="Sessions" onOpenChange={setOpen} open={open} side="left">
                <div style={{ display: "grid", gap: "var(--space-12)", padding: "var(--space-16)" }}>
                    <Input aria-label="Filter sessions" placeholder="Filter sessions" />
                    <p style={{ margin: 0 }}>
                        The panel is modal: focus stays inside it, the page behind it does not scroll, and Escape closes
                        it.
                    </p>
                </div>
            </Drawer>
        </>
    );
}

const meta = {
    args: {
        children: null,
        label: "Sessions",
        onOpenChange: () => undefined,
        open: false,
    },
    component: Drawer,
    title: "Components/Drawer",
} satisfies Meta<typeof Drawer>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the modal panel, Escape, focus return and content that survives a close. */
export const Sessions: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const openButton = canvas.getByRole("button", { name: "Open drawer" });

        await userEvent.click(openButton);

        const panel = await screen.findByRole("dialog", { name: "Sessions" });

        await expect(panel).toBeVisible();
        await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true));

        const field = within(panel).getByRole("textbox", { name: "Filter sessions" });

        await userEvent.type(field, "parser");

        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(panel).not.toBeVisible());
        await waitFor(() => expect(openButton).toHaveFocus());

        await userEvent.click(openButton);
        await expect(panel).toBeVisible();
        await expect(within(panel).getByRole("textbox", { name: "Filter sessions" })).toHaveValue("parser");
    },
    render: () => <DrawerDemo />,
};
