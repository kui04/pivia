import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactElement } from "react";

import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { ToastProvider } from "./Toast";
import { useToast } from "./useToast";

function SaveFailureDemo(): ReactElement {
    const toast = useToast();

    const save = (): void => {
        const id = toast.add({
            actionProps: {
                children: "Retry",
                onClick: () => {
                    toast.update(id, {
                        description: "The server accepted the changes.",
                        title: "Changes saved",
                        type: "success",
                    });
                },
            },
            description: "The server did not respond. Your changes are still here.",
            title: "Save failed",
            type: "error",
        });
    };

    return (
        <Button onClick={save} type="button">
            Save changes
        </Button>
    );
}

const meta = {
    args: {
        position: "top-center",
        timeout: 0,
    },
    argTypes: {
        position: {
            control: "select",
            options: ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"],
        },
        timeout: { control: "number" },
    },
    component: ToastProvider,
    title: "Components/Toast",
} satisfies Meta<typeof ToastProvider>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Reports a failed save, retries it into a success, then dismisses the toast. */
export const SaveFailure: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);

        await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));

        const toast = await screen.findByRole("dialog", { name: "Save failed" });

        await expect(within(toast).getByText("The server did not respond. Your changes are still here.")).toBeVisible();
        await expect(within(toast).getByRole("button", { name: "Retry" })).toBeVisible();

        await userEvent.click(within(toast).getByRole("button", { name: "Retry" }));

        const updated = await screen.findByRole("dialog", { name: "Changes saved" });

        await expect(within(updated).getByText("The server accepted the changes.")).toBeVisible();

        await userEvent.click(within(updated).getByRole("button", { name: "Dismiss toast" }));
        await waitFor(() => expect(document.querySelectorAll("[data-slot='toast']")).toHaveLength(0));
    },
    render: (args) => (
        <ToastProvider {...args}>
            <SaveFailureDemo />
        </ToastProvider>
    ),
};
