import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Field } from "../Field";
import { Fieldset } from "../Fieldset";
import { Input } from "../Input";
import { Select } from "../Select";
import { Form } from "./Form";

const onFormSubmit = fn();

const visibilityOptions = [
    { label: "Private", value: "private" },
    { label: "Team", value: "team" },
] as const;

const meta = {
    args: {
        onFormSubmit,
    },
    argTypes: {
        onFormSubmit: { control: false },
    },
    component: Form,
    title: "Components/Form",
} satisfies Meta<typeof Form>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the blocked submit, the first invalid focus and the successful values. */
export const SubmitValidation: Story = {
    play: async ({ canvasElement }) => {
        onFormSubmit.mockClear();

        const canvas = within(canvasElement);
        const name = canvas.getByLabelText("Name");
        const submit = canvas.getByRole("button", { name: "Save" });

        await userEvent.click(submit);

        await waitFor(() => expect(canvas.getByRole("alert")).toBeVisible());
        await expect(name).toHaveAttribute("aria-invalid", "true");
        await expect(name).toHaveFocus();
        await expect(canvas.getByText("Shown in the workspace.")).not.toBeVisible();
        await expect(onFormSubmit).not.toHaveBeenCalled();

        await userEvent.type(name, "Atlas");
        await userEvent.click(submit);

        await expect(onFormSubmit).toHaveBeenCalledWith(
            expect.objectContaining({ name: "Atlas", visibility: "private" }),
            expect.anything(),
        );
    },
    render: () => (
        <Form onFormSubmit={onFormSubmit} style={{ display: "grid", gap: "var(--space-16)", maxWidth: "24rem" }}>
            <Fieldset legend="Project details">
                <Field description="Shown in the workspace." label="Name" name="name">
                    <Input placeholder="e.g. Atlas" required />
                </Field>
                <Field label="Visibility" name="visibility" nativeLabel={false}>
                    <Select defaultValue="private" options={visibilityOptions} />
                </Field>
            </Fieldset>
            <Button type="submit">Save</Button>
        </Form>
    ),
};
