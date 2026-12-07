import type { Meta, StoryObj } from "@storybook/react-vite";

import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { RenameSessionDialog, type RenameSessionDialogProps } from "./RenameSessionDialog";

function RenameSessionHarness(props: RenameSessionDialogProps) {
    const [open, setOpen] = useState(props.open);
    return (
        <RenameSessionDialog
            {...props}
            onOpenChange={(nextOpen) => {
                setOpen(nextOpen);
                props.onOpenChange(nextOpen);
            }}
            open={open}
        />
    );
}

const meta = {
    args: {
        initialName: "Sidebar UI rewrite",
        onOpenChange: fn(),
        onSubmit: fn(() => Promise.resolve()),
        open: true,
    },
    component: RenameSessionHarness,
    parameters: {
        layout: "centered",
    },
    title: "Features/Workspace/RenameSessionDialog",
} satisfies Meta<RenameSessionDialogProps>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ args }) => {
        const dialog = await screen.findByRole("dialog", { name: "Rename session" });
        const ui = within(dialog);

        const input = ui.getByLabelText("Session name");
        await expect(input).toHaveValue("Sidebar UI rewrite");

        await userEvent.clear(input);
        await userEvent.click(ui.getByRole("button", { name: "Save" }));
        await expect(await ui.findByRole("alert")).toHaveTextContent("Session name cannot be empty.");

        await userEvent.type(input, "  Workspace actions  ");
        await userEvent.click(ui.getByRole("button", { name: "Save" }));

        await expect(args.onSubmit).toHaveBeenCalledWith("Workspace actions");
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename session" })).not.toBeInTheDocument());
    },
};

export const ErrorState: Story = {
    args: {
        onSubmit: fn(() => Promise.reject(new Error("The session is not attached."))),
    },
    play: async () => {
        const dialog = await screen.findByRole("dialog", { name: "Rename session" });
        const ui = within(dialog);

        await userEvent.click(ui.getByRole("button", { name: "Save" }));
        await expect(await ui.findByRole("alert")).toHaveTextContent("The session is not attached.");
        await expect(ui.getByLabelText("Session name")).toHaveFocus();
    },
};

export const PendingLock: Story = {
    args: {
        onSubmit: fn(
            () =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, 120);
                }),
        ),
    },
    play: async () => {
        const dialog = await screen.findByRole("dialog", { name: "Rename session" });
        const ui = within(dialog);

        await userEvent.click(ui.getByRole("button", { name: "Save" }));
        await expect(await ui.findByRole("button", { name: "Saving…" })).toBeDisabled();

        await userEvent.keyboard("{Escape}");
        await expect(screen.getByRole("dialog", { name: "Rename session" })).toBeInTheDocument();

        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename session" })).not.toBeInTheDocument());
    },
};
