import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { ImageViewer, type ImageViewerProps } from "./ImageViewer";

const imageCaption = "Sunset over layered mountains";
const imageSrc = "/image-fixture.svg";

type ViewerHarnessProps = Pick<ImageViewerProps, "alt" | "caption" | "src">;

function ViewerHarness({ alt, caption, src }: ViewerHarnessProps): ReactElement {
    const [open, setOpen] = useState(false);

    return (
        <>
            <Button onClick={() => setOpen(true)} type="button">
                Open screenshot
            </Button>
            <ImageViewer alt={alt} caption={caption} onOpenChange={setOpen} open={open} src={src} />
        </>
    );
}

const meta = {
    args: {
        alt: imageCaption,
        caption: imageCaption,
        onOpenChange: () => {},
        open: false,
        src: imageSrc,
    },
    argTypes: {
        onOpenChange: { control: false },
        open: { control: false },
    },
    component: ImageViewer,
    title: "Components/ImageViewer",
} satisfies Meta<typeof ImageViewer>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Opens the viewer, loads the image, zooms and closes it. */
export const InspectScreenshot: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const trigger = canvas.getByRole("button", { name: "Open screenshot" });

        await userEvent.click(trigger);

        const dialog = await screen.findByRole("dialog", { name: "Image viewer" });
        const image = within(dialog).getByRole("img", { name: imageCaption });

        await waitFor(() => expect(image).toHaveAttribute("data-status", "loaded"), { timeout: 5000 });
        await waitFor(() =>
            expect(
                within(dialog).getByText(imageCaption, { selector: "[data-slot='image-viewer-caption']" }),
            ).toBeVisible(),
        );

        const zoom = within(dialog).getByRole("status");

        await expect(zoom).toHaveTextContent("100%");
        await userEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
        await waitFor(() => expect(Number.parseInt(zoom.textContent, 10)).toBeGreaterThan(100));

        await userEvent.click(within(dialog).getByRole("button", { name: "Reset zoom" }));
        await waitFor(() => expect(zoom).toHaveTextContent("100%"));

        await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());
    },
    render: (args) => <ViewerHarness alt={args.alt} caption={args.caption} src={args.src} />,
};
