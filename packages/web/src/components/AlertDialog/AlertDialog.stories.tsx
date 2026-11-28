import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { AlertDialog } from "./AlertDialog";

const onConfirm = fn();

const meta = {
    args: {
        confirmLabel: "Delete",
        description: "The file will be removed permanently. This action cannot be undone.",
        destructive: true,
        onConfirm,
        title: "Delete this file?",
        trigger: (
            <Button type="button" variant="secondary">
                Delete file
            </Button>
        ),
    },
    argTypes: {
        onConfirm: { control: false },
        trigger: { control: false },
    },
    component: AlertDialog,
    title: "Components/AlertDialog",
} satisfies Meta<typeof AlertDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the destructive confirmation, the blocked backdrop and the focus return. */
export const DeleteConfirmation: Story = {
    play: async ({ canvasElement }) => {
        onConfirm.mockClear();

        const canvas = within(canvasElement);
        const trigger = canvas.getByRole("button", { name: "Delete file" });

        await userEvent.click(trigger);

        const dialog = await screen.findByRole("alertdialog", { name: "Delete this file?" });
        const cancel = within(dialog).getByRole("button", { name: "Cancel" });

        await waitFor(() => expect(cancel).toHaveFocus());
        await expect(dialog).toHaveAttribute("aria-modal", "true");

        const backdrop = document.querySelector<HTMLElement>("[data-slot='alert-dialog-backdrop']");

        await expect(backdrop).not.toBeNull();
        if (backdrop !== null) {
            await userEvent.click(backdrop, { pointerEventsCheck: 0 });
        }
        await expect(screen.getByRole("alertdialog", { name: "Delete this file?" })).toBeInTheDocument();

        const confirm = within(dialog).getByRole("button", { name: "Delete" });

        await expect(confirm).toHaveAttribute("data-variant", "destructive");
        await userEvent.click(confirm);
        await expect(onConfirm).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());
    },
};
