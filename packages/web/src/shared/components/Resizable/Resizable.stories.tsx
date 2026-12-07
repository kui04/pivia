import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { ResizableGroup, ResizablePanel, ResizableSeparator } from "./index";

function NestedResizableDemo(): ReactElement {
    const navPanelRef = usePanelRef();
    const [collapsed, setCollapsed] = useState(false);

    return (
        <div style={{ display: "grid", gap: "var(--space-8)" }}>
            <div style={{ alignItems: "center", display: "flex", gap: "var(--space-8)" }}>
                <Button
                    onClick={() => {
                        const panel = navPanelRef.current;
                        if (panel === null) {
                            return;
                        }
                        if (panel.isCollapsed()) {
                            panel.expand();
                        } else {
                            panel.collapse();
                        }
                    }}
                    size="md"
                    type="button"
                    variant="secondary"
                >
                    {collapsed ? "Expand navigation" : "Collapse navigation"}
                </Button>
            </div>
            <div
                style={{
                    blockSize: "400px",
                    border: "var(--border-width) solid var(--color-outline-variant)",
                    borderRadius: "var(--shape-corner-small)",
                    overflow: "hidden",
                }}
            >
                <ResizableGroup orientation="horizontal">
                    <ResizablePanel
                        collapsible
                        defaultSize="25%"
                        id="demo-nav"
                        minSize="120px"
                        onResize={() => {
                            const nextCollapsed = navPanelRef.current?.isCollapsed() ?? false;
                            setCollapsed((prev) => (prev === nextCollapsed ? prev : nextCollapsed));
                        }}
                        panelRef={navPanelRef}
                    >
                        <div style={{ padding: "var(--space-16)" }}>Navigation (collapsible)</div>
                    </ResizablePanel>
                    <ResizableSeparator aria-label="Resize navigation" />
                    <ResizablePanel id="demo-main" minSize="220px">
                        <ResizableGroup orientation="vertical">
                            <ResizablePanel defaultSize="65%" id="demo-editor" minSize="120px">
                                <div style={{ padding: "var(--space-16)" }}>Primary content</div>
                            </ResizablePanel>
                            <ResizableSeparator aria-label="Resize console" />
                            <ResizablePanel defaultSize="35%" id="demo-console" minSize="90px">
                                <div style={{ padding: "var(--space-16)" }}>Secondary output</div>
                            </ResizablePanel>
                        </ResizableGroup>
                    </ResizablePanel>
                </ResizableGroup>
            </div>
        </div>
    );
}

const meta = {
    component: ResizableGroup,
    title: "Components/Resizable",
} satisfies Meta<typeof ResizableGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Demonstrates nested horizontal and vertical groups with smooth collapse and keyboard resizing. */
export const NestedGroups: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const navDivider = canvas.getByRole("separator", { name: "Resize navigation" });
        const consoleDivider = canvas.getByRole("separator", { name: "Resize console" });

        await expect(navDivider).toHaveAttribute("aria-orientation", "vertical");
        await expect(consoleDivider).toHaveAttribute("aria-orientation", "horizontal");

        const initialNavValue = Number(navDivider.getAttribute("aria-valuenow"));
        navDivider.focus();
        await userEvent.keyboard("{ArrowRight}");

        await waitFor(async () => {
            await expect(Number(navDivider.getAttribute("aria-valuenow"))).toBeGreaterThan(initialNavValue);
        });

        const initialConsoleValue = Number(consoleDivider.getAttribute("aria-valuenow"));
        consoleDivider.focus();
        await userEvent.keyboard("{ArrowDown}");

        await waitFor(async () => {
            await expect(Number(consoleDivider.getAttribute("aria-valuenow"))).toBeGreaterThan(initialConsoleValue);
        });

        const navPanel = canvasElement.querySelector('[data-panel][id="demo-nav"]');
        if (!(navPanel instanceof HTMLElement)) {
            throw new Error("Expected demo-nav panel element");
        }

        await userEvent.click(canvas.getByRole("button", { name: "Collapse navigation" }));
        await waitFor(async () => {
            await expect(canvas.getByRole("button", { name: "Expand navigation" })).toBeVisible();
            await expect(navPanel).toHaveAttribute("data-collapsed", "true");
        });

        await userEvent.click(canvas.getByRole("button", { name: "Expand navigation" }));
        await waitFor(async () => {
            await expect(canvas.getByRole("button", { name: "Collapse navigation" })).toBeVisible();
            await expect(navPanel).not.toHaveAttribute("data-collapsed");
        });
    },
    render: () => <NestedResizableDemo />,
};
