import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, userEvent, within } from "storybook/test";

import { Input } from "./Input";

const meta = {
    args: {
        "aria-label": "Project name",
        placeholder: "e.g. Atlas",
    },
    argTypes: {
        placeholder: { control: "text" },
        type: { control: "text" },
    },
    component: Input,
    title: "Components/Input",
} satisfies Meta<typeof Input>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the editable and disabled states; Field owns the label, hint and error wiring. */
export const States: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const input = canvas.getByRole("textbox", { name: "Project name" });

        await userEvent.click(input);
        await userEvent.type(input, "Atlas");
        await expect(input).toHaveValue("Atlas");
        await expect(input).toHaveFocus();

        const disabled = canvas.getByRole("textbox", { name: "Disabled field" });
        await expect(disabled).toBeDisabled();
        await userEvent.type(disabled, "Ignored");
        await expect(disabled).toHaveValue("");
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-16)", maxWidth: "20rem" }}>
            <Input aria-label="Project name" placeholder="e.g. Atlas" />
            <Input aria-label="Disabled field" disabled placeholder="Disabled" />
        </div>
    ),
};
