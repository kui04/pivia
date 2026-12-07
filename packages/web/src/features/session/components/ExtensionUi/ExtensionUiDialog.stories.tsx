import type { SessionUiDialogRequest, SessionUiResponse } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, screen, within } from "storybook/test";

import { ExtensionUiDialog } from "./ExtensionUiDialog";

const onReply = fn<(reply: SessionUiResponse) => void>();
const onMinimize = fn();

const selectRequest: SessionUiDialogRequest = {
    id: "req-select",
    method: "select",
    options: ["main", "dev"],
    title: "Choose a branch",
    type: "extension_ui_request",
};

const confirmRequest: SessionUiDialogRequest = {
    id: "req-confirm",
    message: "This resumes the turn.",
    method: "confirm",
    title: "Continue?",
    type: "extension_ui_request",
};

const inputRequest: SessionUiDialogRequest = {
    id: "req-input",
    method: "input",
    placeholder: "a short name",
    title: "Name this session",
    type: "extension_ui_request",
};

const editorRequest: SessionUiDialogRequest = {
    id: "req-editor",
    method: "editor",
    prefill: "first",
    title: "Edit the summary",
    type: "extension_ui_request",
};

const meta = {
    args: {
        error: null,
        onMinimize,
        onReply,
        pending: false,
        remainingSeconds: null,
        request: selectRequest,
    },
    component: ExtensionUiDialog,
    title: "Features/Session/ExtensionUiDialog",
} satisfies Meta<typeof ExtensionUiDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Select: Story = {
    args: { remainingSeconds: 5, request: selectRequest },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Choose a branch" });
        const confirm = within(dialog).getByRole("button", { name: "Confirm" });

        await expect(within(dialog).getByText("Closes in 5s.")).toBeVisible();
        await expect(confirm).toBeDisabled();

        await userEvent.click(within(dialog).getByRole("radio", { name: "dev" }));
        await userEvent.click(confirm);

        await expect(onReply).toHaveBeenCalledWith({
            id: "req-select",
            type: "extension_ui_response",
            value: "dev",
        });
    },
};

export const SelectWithoutOptions: Story = {
    args: { request: { ...selectRequest, id: "req-empty", options: [] } },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Choose a branch" });

        await expect(within(dialog).getByText("This extension provided no options.")).toBeVisible();
        await expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeDisabled();
        await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        await expect(onReply).toHaveBeenCalledWith({
            cancelled: true,
            id: "req-empty",
            type: "extension_ui_response",
        });
    },
};

export const Confirm: Story = {
    args: { request: confirmRequest },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Continue?" });

        await expect(within(dialog).getByText("This resumes the turn.")).toBeVisible();
        await userEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
        await expect(onReply).toHaveBeenCalledWith({
            confirmed: true,
            id: "req-confirm",
            type: "extension_ui_response",
        });
    },
};

export const ConfirmCancel: Story = {
    args: { request: { ...confirmRequest, id: "req-confirm-cancel" } },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Continue?" });

        await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        await expect(onReply).toHaveBeenCalledWith({
            cancelled: true,
            id: "req-confirm-cancel",
            type: "extension_ui_response",
        });
    },
};

export const Input: Story = {
    args: { request: inputRequest },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Name this session" });
        const field = within(dialog).getByRole("textbox", { name: "Your answer" });

        await userEvent.type(field, "weekly review");
        await userEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
        await expect(onReply).toHaveBeenCalledWith({
            id: "req-input",
            type: "extension_ui_response",
            value: "weekly review",
        });
    },
};

export const InputEmpty: Story = {
    args: { request: { ...inputRequest, id: "req-input-empty" } },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Name this session" });

        await userEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
        await expect(onReply).toHaveBeenCalledWith({
            id: "req-input-empty",
            type: "extension_ui_response",
            value: "",
        });
    },
};

export const Editor: Story = {
    args: { request: editorRequest },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Edit the summary" });
        const editor = within(dialog).getByRole("textbox", { name: "Editor content" });

        await expect(editor).toHaveValue("first");
        await userEvent.click(editor);
        await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
        await expect(editor).toHaveValue("first\n");

        await userEvent.keyboard("{Enter}");
        await expect(onReply).toHaveBeenCalledWith({
            id: "req-editor",
            type: "extension_ui_response",
            value: "first\n",
        });
    },
};

export const Pending: Story = {
    args: { error: "The connection closed.", pending: true, request: { ...selectRequest, id: "req-pending" } },
    play: async ({ userEvent }) => {
        onReply.mockClear();
        onMinimize.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Choose a branch" });

        await expect(within(dialog).getByRole("alert")).toHaveTextContent("The connection closed.");
        await expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeDisabled();
        await expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
        await expect(within(dialog).getByRole("button", { name: "Hide" })).toBeEnabled();

        await userEvent.keyboard("{Escape}");
        await expect(screen.getByRole("dialog", { name: "Choose a branch" })).toBeInTheDocument();
        await expect(onReply).not.toHaveBeenCalled();

        await userEvent.click(within(dialog).getByRole("button", { name: "Hide" }));
        await expect(onMinimize).toHaveBeenCalledTimes(1);
    },
};

export const Minimize: Story = {
    args: { request: { ...confirmRequest, id: "req-minimize" } },
    play: async ({ userEvent }) => {
        onMinimize.mockClear();
        const dialog = await screen.findByRole("dialog", { name: "Continue?" });

        await userEvent.click(within(dialog).getByRole("button", { name: "Hide" }));
        await expect(onMinimize).toHaveBeenCalledTimes(1);
    },
};
