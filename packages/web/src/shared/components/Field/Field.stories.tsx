import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Input } from "../Input";
import { Field } from "./Field";

function FieldWithError(): ReactElement {
    const [error, setError] = useState<string | undefined>(undefined);

    return (
        <div style={{ display: "grid", gap: "var(--space-12)", maxWidth: "24rem" }}>
            <Button
                onClick={() => {
                    setError((current) =>
                        current === undefined ? "A project with this name already exists." : undefined,
                    );
                }}
                type="button"
                variant="secondary"
            >
                Toggle error
            </Button>
            <Field
                description="This name is shown in the workspace."
                error={error}
                label="Project name"
                name="project-name"
            >
                <Input defaultValue="Atlas" />
            </Field>
            <Field description="Visible while the value is invalid." invalid label="Team name" name="team-name">
                <Input defaultValue="Core" />
            </Field>
        </div>
    );
}

const meta = {
    args: {
        children: <Input placeholder="e.g. Atlas" />,
        description: "This name is shown in the workspace.",
        label: "Project name",
        name: "project-name",
    },
    argTypes: {
        children: { control: false },
        description: { control: "text" },
        error: { control: "text" },
        label: { control: "text" },
    },
    component: Field,
    title: "Components/Field",
} satisfies Meta<typeof Field>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the hint, the error swap, invalid without a message, and the stable field height. */
export const Messages: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const input = canvas.getByLabelText("Project name");
        const description = canvas.getByText("This name is shown in the workspace.");
        const field = canvasElement.querySelector<HTMLElement>("[data-slot='field']");
        const height = field === null ? 0 : field.getBoundingClientRect().height;

        await expect(input).toHaveAccessibleDescription("This name is shown in the workspace.");
        await expect(description).toBeVisible();

        await userEvent.click(canvas.getByRole("button", { name: "Toggle error" }));

        await expect(await canvas.findByRole("alert")).toHaveTextContent("A project with this name already exists.");
        await expect(input).toHaveAttribute("aria-invalid", "true");
        await waitFor(() => expect(description).not.toBeVisible());
        if (field !== null) {
            await expect(Math.round(field.getBoundingClientRect().height)).toBe(Math.round(height));
        }

        const invalidWithoutMessage = canvas.getByLabelText("Team name");
        await expect(invalidWithoutMessage).toHaveAttribute("aria-invalid", "true");
        await expect(canvas.getAllByRole("alert")).toHaveLength(1);

        await userEvent.click(canvas.getByRole("button", { name: "Toggle error" }));

        await waitFor(() => expect(canvas.queryByRole("alert")).not.toBeInTheDocument());
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        await waitFor(() => expect(description).toBeVisible());
        if (field !== null) {
            await expect(Math.round(field.getBoundingClientRect().height)).toBe(Math.round(height));
        }
    },
    render: () => <FieldWithError />,
};
