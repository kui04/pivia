import type { Meta, StoryObj } from "@storybook/react-vite";

import { Copy, Ellipsis, Pencil, Trash } from "lucide-react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { IconButton } from "../IconButton";
import { Menu, MenuItem, MenuSeparator } from "./Menu";

const onCopy = fn();

const meta = {
    args: {
        children: (
            <>
                <MenuItem icon={<Copy />} onClick={onCopy} shortcut="Ctrl+C">
                    Copy
                </MenuItem>
                <MenuItem icon={<Pencil />} shortcut="Ctrl+E">
                    Rename
                </MenuItem>
                <MenuSeparator />
                <MenuItem destructive icon={<Trash />}>
                    Delete
                </MenuItem>
            </>
        ),
        trigger: (
            <IconButton label="Message actions">
                <Ellipsis />
            </IconButton>
        ),
    },
    argTypes: {
        children: { control: false },
        trigger: { control: false },
    },
    component: Menu,
    title: "Components/Menu",
} satisfies Meta<typeof Menu>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the trigger semantics, the keyboard path, the item parts and focus return. */
export const MessageActions: Story = {
    play: async ({ canvasElement }) => {
        onCopy.mockClear();

        const canvas = within(canvasElement);
        const trigger = canvas.getByRole("button", { name: "Message actions" });

        await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
        await expect(trigger).toHaveAttribute("aria-expanded", "false");

        trigger.focus();
        await userEvent.keyboard("{Enter}");

        const menu = await screen.findByRole("menu");

        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        await expect(within(menu).getAllByRole("menuitem")).toHaveLength(3);
        await expect(within(menu).getByRole("separator")).toBeInTheDocument();

        await userEvent.keyboard("{ArrowDown}");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());

        await userEvent.click(trigger);

        const reopened = await screen.findByRole("menu");

        await userEvent.click(within(reopened).getByRole("menuitem", { name: "Copy" }));
        await expect(onCopy).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());
    },
};
