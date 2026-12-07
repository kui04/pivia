import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, userEvent, within } from "storybook/test";

import { Image } from "./Image";

const onOpen = fn();

const meta = {
    args: {
        alt: "Attachment preview",
        onOpen,
        src: "/image-fixture.svg",
    },
    argTypes: {
        onOpen: { control: false },
        src: { control: "text" },
    },
    component: Image,
    title: "Components/Image",
} satisfies Meta<typeof Image>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Shows a plain image, the dialog trigger and the broken-image fallback. */
export const AttachmentPreview: Story = {
    play: async ({ canvasElement }) => {
        onOpen.mockClear();

        const canvas = within(canvasElement);
        const display = canvas.getByRole("img", { name: "Sunset over layered mountains" });

        await expect(display).toHaveAttribute("src", "/image-fixture.svg");
        await expect(display).toHaveAttribute("decoding", "async");
        await expect(display).toHaveAttribute("loading", "lazy");

        const trigger = canvas.getByRole("button", { name: "View image: Attachment preview" });

        await expect(trigger).toHaveAttribute("type", "button");
        await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");

        await userEvent.click(trigger);
        await expect(onOpen).toHaveBeenCalledTimes(1);

        const broken = canvas.getByRole("img", { name: "Missing attachment" });

        await expect(broken).toHaveAttribute("src", "data:image/png;base64,not-an-image");
    },
    render: (args) => (
        <div style={{ display: "grid", gap: "var(--space-24)", maxWidth: "20rem" }}>
            <figure style={{ display: "grid", gap: "var(--space-8)", margin: 0 }}>
                <Image alt="Sunset over layered mountains" src="/image-fixture.svg" />
                <figcaption style={{ color: "var(--color-on-surface-variant)", fontSize: "var(--type-caption-size)" }}>
                    Display image
                </figcaption>
            </figure>
            <figure style={{ display: "grid", gap: "var(--space-8)", margin: 0 }}>
                <Image {...args} />
                <figcaption style={{ color: "var(--color-on-surface-variant)", fontSize: "var(--type-caption-size)" }}>
                    Dialog trigger
                </figcaption>
            </figure>
            <figure style={{ display: "grid", gap: "var(--space-8)", margin: 0 }}>
                <Image alt="Missing attachment" src="data:image/png;base64,not-an-image" />
                <figcaption style={{ color: "var(--color-on-surface-variant)", fontSize: "var(--type-caption-size)" }}>
                    Broken image
                </figcaption>
            </figure>
        </div>
    ),
};
