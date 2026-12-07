import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Dialog, DialogActions, DialogClose, DialogDescription, DialogHeader, DialogTitle } from "./Dialog";

function DialogDemo(): ReactElement {
    const [open, setOpen] = useState(false);

    return (
        <Dialog onOpenChange={setOpen} open={open} trigger={<Button type="button">Open dialog</Button>}>
            <DialogHeader>
                <DialogTitle>Create project</DialogTitle>
                <DialogDescription>Set up a project for the current workspace.</DialogDescription>
            </DialogHeader>
            <DialogActions>
                <DialogClose render={<Button type="button" variant="secondary" />}>Cancel</DialogClose>
                <DialogClose render={<Button type="button" />}>Create</DialogClose>
            </DialogActions>
        </Dialog>
    );
}

const meta = {
    args: {
        children: null,
    },
    component: Dialog,
    title: "Components/Dialog",
} satisfies Meta<typeof Dialog>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the modal focus entry, the focus trap, Escape and focus return. */
export const Basic: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const trigger = canvas.getByRole("button", { name: "Open dialog" });

        await userEvent.click(trigger);

        const dialog = await screen.findByRole("dialog", { name: "Create project" });

        await expect(dialog).toHaveAttribute("aria-modal", "true");
        await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

        within(dialog).getByRole("button", { name: "Create" }).focus();
        await userEvent.tab();
        await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());

        await userEvent.click(trigger);

        const reopened = await screen.findByRole("dialog", { name: "Create project" });

        await userEvent.click(within(reopened).getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());
    },
    render: () => <DialogDemo />,
};
