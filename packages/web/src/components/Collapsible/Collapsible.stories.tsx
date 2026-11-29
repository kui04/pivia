import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./Collapsible";

const content = "Collapsible content mounts on open and unmounts on close.";

const meta = {
    args: {
        children: (
            <>
                <CollapsibleTrigger render={<Button type="button" variant="secondary" />}>Details</CollapsibleTrigger>
                <CollapsiblePanel>
                    <p style={{ margin: 0 }}>{content}</p>
                </CollapsiblePanel>
            </>
        ),
    },
    argTypes: {
        children: { control: false },
    },
    component: Collapsible,
    title: "Components/Collapsible",
} satisfies Meta<typeof Collapsible>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows the closed and open states, the panel mount cycle and the trigger wiring. */
export const Details: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const trigger = canvas.getByRole("button", { name: "Details" });

        await expect(trigger).toHaveAttribute("aria-expanded", "false");
        await expect(trigger).not.toHaveAttribute("aria-controls");
        await expect(canvas.queryByText(content)).not.toBeInTheDocument();

        await userEvent.click(trigger);

        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        await expect(trigger).toHaveAttribute("data-panel-open");
        await waitFor(async () => {
            await expect(canvas.getByText(content)).toBeVisible();
        });

        const panelId = trigger.getAttribute("aria-controls");

        await expect(panelId).toBeTruthy();
        if (panelId !== null) {
            await expect(document.getElementById(panelId)).toBeInTheDocument();
        }

        await userEvent.click(trigger);

        await expect(trigger).toHaveAttribute("aria-expanded", "false");
        await waitFor(async () => {
            await expect(canvas.queryByText(content)).not.toBeInTheDocument();
        });
    },
};
