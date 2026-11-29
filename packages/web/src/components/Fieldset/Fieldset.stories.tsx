import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, within } from "storybook/test";

import { Field } from "../Field";
import { Input } from "../Input";
import { Fieldset } from "./Fieldset";

const fields = (
    <>
        <Field label="Company" name="company">
            <Input placeholder="Enter company name" />
        </Field>
        <Field label="Tax ID" name="tax-id">
            <Input placeholder="Enter fiscal number" />
        </Field>
    </>
);

const meta = {
    args: {
        children: fields,
        legend: "Billing details",
    },
    argTypes: {
        children: { control: false },
        legend: { control: "text" },
    },
    component: Fieldset,
    title: "Components/Fieldset",
} satisfies Meta<typeof Fieldset>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows an enabled group and a disabled group that disables its fields. */
export const Groups: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const group = canvas.getByRole("group", { name: "Billing details" });

        await expect(within(group).getByLabelText("Company")).toBeEnabled();
        await expect(within(group).getByLabelText("Tax ID")).toBeEnabled();

        const disabledGroup = canvas.getByRole("group", { name: "Archived billing" });

        await expect(within(disabledGroup).getByLabelText("Legacy company")).toBeDisabled();
    },
    render: () => (
        <div style={{ display: "grid", gap: "var(--space-24)", maxWidth: "24rem" }}>
            <Fieldset legend="Billing details">{fields}</Fieldset>
            <Fieldset disabled legend="Archived billing">
                <Field label="Legacy company" name="legacy-company">
                    <Input placeholder="Enter company name" />
                </Field>
            </Fieldset>
        </div>
    ),
};
