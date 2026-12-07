import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, userEvent, within } from "storybook/test";

import { RadioGroup, RadioGroupItem } from "./RadioGroup";

const meta = {
    args: {
        children: null,
    },
    component: RadioGroup,
    title: "Components/RadioGroup",
} satisfies Meta<typeof RadioGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows selection, arrow-key movement, the roving tab stop and a disabled item. */
export const Branch: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const main = canvas.getByRole("radio", { name: "main" });
        const dev = canvas.getByRole("radio", { name: "dev" });
        const release = canvas.getByRole("radio", { name: "release" });
        const legacy = canvas.getByRole("radio", { name: "legacy" });

        await expect(main).toBeChecked();
        await userEvent.click(dev);
        await expect(dev).toBeChecked();
        await expect(main).not.toBeChecked();

        dev.focus();
        await userEvent.keyboard("{ArrowDown}");
        await expect(release).toBeChecked();

        await userEvent.click(legacy);
        await expect(legacy).not.toBeChecked();
        await expect(release).toBeChecked();
        await expect(legacy).toHaveAttribute("aria-disabled", "true");

        const tabbable = canvas.getAllByRole("radio").filter((radio) => radio.getAttribute("tabindex") === "0");
        await expect(tabbable).toHaveLength(1);
    },
    render: () => (
        <RadioGroup ariaLabel="Branch" defaultValue="main">
            <RadioGroupItem value="main">main</RadioGroupItem>
            <RadioGroupItem value="dev">dev</RadioGroupItem>
            <RadioGroupItem value="release">release</RadioGroupItem>
            <RadioGroupItem disabled value="legacy">
                legacy
            </RadioGroupItem>
        </RadioGroup>
    ),
};
