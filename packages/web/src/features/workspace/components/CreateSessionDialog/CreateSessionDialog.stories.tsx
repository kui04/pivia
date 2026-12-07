import type { DirectoryListResponse } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { CreateSessionDialog, type CreateSessionDialogProps } from "./CreateSessionDialog";

const TREE: Record<string, DirectoryListResponse> = {
    "/": {
        directories: ["home", "tmp"],
        parent: null,
        path: "/",
        truncated: false,
    },
    "/home": {
        directories: ["dev"],
        parent: "/",
        path: "/home",
        truncated: false,
    },
    "/home/dev": {
        directories: ["notes", "pivia-rewrite", "sandbox"],
        parent: "/home",
        path: "/home/dev",
        truncated: false,
    },
    "/home/dev/pivia-rewrite": {
        directories: [".agents", "docs", "packages"],
        parent: "/home/dev",
        path: "/home/dev/pivia-rewrite",
        truncated: false,
    },
    "/home/dev/pivia-rewrite/packages": {
        directories: ["protocol", "server", "web"],
        parent: "/home/dev/pivia-rewrite",
        path: "/home/dev/pivia-rewrite/packages",
        truncated: false,
    },
};

const listDirectoriesStub: CreateSessionDialogProps["onListDirectories"] = (path) => {
    const target = path ?? "/home/dev";
    const listing = TREE[target] ?? {
        directories: ["archive", "logs"],
        parent: "/home/dev",
        path: target,
        truncated: false,
    };
    return Promise.resolve(listing);
};

function CreateSessionHarness(props: CreateSessionDialogProps) {
    const [open, setOpen] = useState(props.open);
    return (
        <CreateSessionDialog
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
        defaultCwd: "/home/dev/pivia-rewrite",
        narrow: false,
        onCreate: fn(() => Promise.resolve()),
        onListDirectories: fn(listDirectoriesStub),
        onOpenChange: fn(),
        open: true,
    },
    component: CreateSessionHarness,
    parameters: {
        layout: "centered",
    },
    title: "Features/Workspace/CreateSessionDialog",
} satisfies Meta<CreateSessionDialogProps>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async () => {
        const dialog = await screen.findByRole("dialog", { name: "New session" });
        const ui = within(dialog);

        const input = ui.getByLabelText("Working directory");
        await waitFor(() => expect(input).toHaveValue("/home/dev/pivia-rewrite"));

        await ui.findByRole("button", { name: "packages" });
        await userEvent.click(ui.getByRole("button", { name: "packages" }));
        await waitFor(() => expect(input).toHaveValue("/home/dev/pivia-rewrite/packages"));
        await ui.findByRole("button", { name: "web" });

        // Open collapsed parent segments via BreadcrumbEllipsis menu and jump back to /home
        await userEvent.click(ui.getByRole("button", { name: "Parent directories" }));
        await userEvent.click(await screen.findByRole("menuitem", { name: "home" }));
        await waitFor(() => expect(input).toHaveValue("/home"));

        await userEvent.click(ui.getByRole("button", { name: "Clear path" }));
        await expect(input).toHaveValue("");

        await userEvent.click(ui.getByRole("button", { name: "Create session" }));
        await expect(await ui.findByRole("alert")).toHaveTextContent("Enter a working directory path.");

        await userEvent.type(input, "/home/dev/pivia-rewrite");
        await userEvent.click(ui.getByRole("button", { name: "Create session" }));

        await waitFor(() => expect(screen.queryByRole("dialog", { name: "New session" })).not.toBeInTheDocument());
    },
};

export const NarrowSheet: Story = {
    args: {
        narrow: true,
    },
    globals: {
        viewport: { isRotated: false, value: "mobile1" },
    },
    play: async () => {
        const drawer = await screen.findByRole("dialog", { name: "New session" });
        const ui = within(drawer);
        await expect(ui.getByRole("button", { name: "Create session" })).toBeVisible();
        await expect(ui.getByRole("button", { name: "Cancel" })).toBeVisible();
        await ui.findByRole("button", { name: "packages" });
    },
};

export const Errors: Story = {
    args: {
        defaultCwd: "/home/dev/pivia-rewrite",
        onCreate: fn(() => Promise.reject(new Error("Directory does not exist on server."))),
        onListDirectories: fn(() => Promise.reject(new Error("Permission denied reading directory."))),
    },
    play: async () => {
        const dialog = await screen.findByRole("dialog", { name: "New session" });
        const ui = within(dialog);

        await expect(await ui.findByText("Permission denied reading directory.")).toBeVisible();
        await expect(ui.getByRole("button", { name: "Retry" })).toBeVisible();

        await userEvent.click(ui.getByRole("button", { name: "Create session" }));
        await expect(await ui.findByRole("alert")).toHaveTextContent("Directory does not exist on server.");
    },
};
