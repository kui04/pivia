import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { Field } from "../Field";
import { Select } from "./Select";

const options = [
    { label: "Private", value: "private" },
    { label: "Team", value: "team" },
    { label: "Public", value: "public" },
];

const meta = {
    args: {
        name: "visibility",
        options,
        placeholder: "Choose visibility",
    },
    argTypes: {
        options: { control: false },
        placeholder: { control: "text" },
    },
    component: Select,
    title: "Components/Select",
} satisfies Meta<typeof Select>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the open and selected state, an invalid field and a disabled trigger. */
export const Visibility: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const trigger = canvas.getByRole("combobox", { name: "Visibility" });

        await expect(trigger).toHaveTextContent("Choose visibility");

        await userEvent.click(trigger);

        const listbox = await screen.findByRole("listbox", { name: "Visibility" }, { timeout: 3000 });

        await userEvent.click(within(listbox).getByRole("option", { name: "Team" }));
        await expect(trigger).toHaveTextContent("Team");
        await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument(), { timeout: 3000 });

        const invalid = canvas.getByRole("combobox", { name: "Archived visibility" });

        await expect(invalid).toHaveAttribute("aria-invalid", "true");
        await expect(canvas.getByText("Choose a visibility before continuing.")).toBeVisible();

        const disabled = canvas.getByRole("combobox", { name: "Locked visibility" });

        await expect(disabled).toBeDisabled();
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-16)", maxWidth: "24rem" }}>
            <Field
                description="This controls who can open the project."
                label="Visibility"
                name="visibility"
                nativeLabel={false}
            >
                <Select options={options} placeholder="Choose visibility" />
            </Field>
            <Field
                error="Choose a visibility before continuing."
                label="Archived visibility"
                name="archived-visibility"
                nativeLabel={false}
            >
                <Select options={options} placeholder="Choose visibility" />
            </Field>
            <Field label="Locked visibility" name="locked-visibility" nativeLabel={false}>
                <Select defaultValue="team" disabled options={options} />
            </Field>
        </div>
    ),
};
