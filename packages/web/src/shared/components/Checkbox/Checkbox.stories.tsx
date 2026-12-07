import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { Checkbox } from "./Checkbox";

const onCheckedChange = fn();

function ControlledCheckbox(): ReactElement {
    const [checked, setChecked] = useState(false);

    return (
        <Checkbox
            checked={checked}
            description="The server fingerprint is kept for the next connection."
            label="Remember this key"
            onCheckedChange={setChecked}
        />
    );
}

const meta = {
    args: {
        checked: false,
        label: "Remember this key",
        onCheckedChange,
    },
    argTypes: {
        description: { control: "text" },
        disabled: { control: "boolean" },
        onCheckedChange: { control: false },
    },
    component: Checkbox,
    title: "Components/Checkbox",
} satisfies Meta<typeof Checkbox>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the off, on, described, disabled and controlled states. */
export const States: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const remember = canvas.getByRole("checkbox", { name: "Remember this key" });

        await expect(remember).not.toBeChecked();
        await expect(remember).toHaveAccessibleDescription("The server fingerprint is kept for the next connection.");

        await userEvent.click(canvas.getByText("Remember this key"));
        await expect(remember).toBeChecked();

        remember.focus();
        await userEvent.keyboard(" ");
        await expect(remember).not.toBeChecked();

        const plain = canvas.getByRole("checkbox", { name: "Email notifications" });
        await expect(plain).toBeChecked();
        await expect(plain).not.toHaveAttribute("aria-describedby");

        const disabled = canvas.getByRole("checkbox", { name: "Disabled option" });
        await expect(disabled).toHaveAttribute("aria-disabled", "true");
        await expect(disabled).toHaveAttribute("tabindex", "-1");
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-16)", maxWidth: "28rem" }}>
            <ControlledCheckbox />
            <Checkbox checked label="Email notifications" onCheckedChange={onCheckedChange} />
            <Checkbox
                checked={false}
                description="Uses more battery."
                label="Sync on Wi-Fi"
                onCheckedChange={onCheckedChange}
            />
            <Checkbox checked disabled label="Disabled option" onCheckedChange={onCheckedChange} />
        </div>
    ),
};
