import type { Meta, StoryObj } from "@storybook/react-vite";

import { Columns2, FileText, GripVertical, PanelLeft, Rows2, Terminal, X } from "lucide-react";
import { type ReactElement, useCallback, useMemo, useRef, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { Button } from "../Button";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { ScrollArea } from "../ScrollArea";
import { SPLIT_PANEL_DRAG_MIME } from "./dock";
import { createSplitLayout, dockExternalData, SplitLayout, splitLayoutPanel, type SplitLayoutState } from "./index";
import styles from "./SplitLayout.stories.module.css";
import { listLayoutPanels } from "./tree";

interface SamplePanelData {
    readonly kind: "document" | "preview" | "terminal";
    readonly summary: string;
    readonly title: string;
}

const SAMPLE_ITEMS: readonly SamplePanelData[] = [
    { kind: "document", summary: "Markdown notes and structured specifications.", title: "Architecture Notes" },
    { kind: "preview", summary: "Interactive visual preview surface.", title: "Live Preview" },
    { kind: "terminal", summary: "Streaming command logs and diagnostics.", title: "Build Output" },
];

const EXTERNAL_ITEM_MIME = "application/x-story-item";

function SplitLayoutDemo(): ReactElement {
    const nextIdRef = useRef(0);
    const nextId = useCallback((): string => {
        nextIdRef.current += 1;
        return `story-node-${nextIdRef.current}`;
    }, []);

    const [sidebarVisible, setSidebarVisible] = useState(true);
    const [layout, setLayout] = useState<SplitLayoutState<SamplePanelData>>(() => {
        const first = createSplitLayout(SAMPLE_ITEMS[0]!, { createId: () => "story-panel-1" });
        return splitLayoutPanel(first, first.focusedPanelId, "horizontal", SAMPLE_ITEMS[1]!, {
            createId: () => "story-panel-2",
        });
    });

    const panelCount = useMemo(() => listLayoutPanels(layout.root).length, [layout.root]);

    const externalDrop = useMemo(
        () => ({
            canDrop: (dataTransfer: DataTransfer) => dataTransfer.types.includes(EXTERNAL_ITEM_MIME),
            onDrop: (
                dataTransfer: DataTransfer,
                targetPanel: { readonly id: string },
                zone: "bottom" | "center" | "left" | "right" | "top",
            ) => {
                const rawIndex = dataTransfer.getData(EXTERNAL_ITEM_MIME);
                if (rawIndex.length === 0) {
                    return;
                }
                const item = SAMPLE_ITEMS[Number(rawIndex)];
                if (item === undefined) {
                    return;
                }
                setLayout((prev) => dockExternalData(prev, targetPanel.id, zone, item, { createId: nextId }));
            },
        }),
        [nextId],
    );

    return (
        <div className={styles.shell}>
            <div className={styles.toolbar}>
                <span className={styles.toolbarTitle}>{`${panelCount} active panel(s)`}</span>
                <Button
                    onClick={() => {
                        setSidebarVisible((open) => !open);
                    }}
                    size="md"
                    type="button"
                    variant={sidebarVisible ? "secondary" : "ghost"}
                >
                    <Icon size="sm">
                        <PanelLeft />
                    </Icon>
                    {sidebarVisible ? "Hide sidebar" : "Show sidebar"}
                </Button>
            </div>
            <div className={styles.bodyRow}>
                {sidebarVisible ? (
                    <aside aria-label="Explorer" className={styles.sidebar}>
                        <p className={styles.sidebarHint}>
                            Parent-owned sidebar beside SplitLayout. Click to split or drag onto any panel edge.
                        </p>
                        <div className={styles.itemList}>
                            {SAMPLE_ITEMS.map((item, index) => (
                                <button
                                    className={styles.itemButton}
                                    draggable
                                    key={item.title}
                                    onClick={() => {
                                        setLayout((prev) =>
                                            splitLayoutPanel(prev, prev.focusedPanelId, "horizontal", item, {
                                                createId: nextId,
                                            }),
                                        );
                                    }}
                                    onDragStart={(event) => {
                                        event.dataTransfer.effectAllowed = "move";
                                        event.dataTransfer.setData(EXTERNAL_ITEM_MIME, String(index));
                                    }}
                                    type="button"
                                >
                                    <span>{item.title}</span>
                                    <Icon size="sm">{item.kind === "terminal" ? <Terminal /> : <FileText />}</Icon>
                                </button>
                            ))}
                        </div>
                    </aside>
                ) : null}
                <div className={styles.splitArea}>
                    <SplitLayout
                        externalDrop={externalDrop}
                        layout={layout}
                        minPanelHeightPx={120}
                        minPanelWidthPx={160}
                        onLayoutChange={setLayout}
                        renderPanel={(panel, meta) => (
                            <section className={styles.demoCard} data-focused={meta.focused || undefined}>
                                <header className={styles.demoHeader}>
                                    {meta.dragHandleProps.draggable ? (
                                        <span aria-hidden="true" className={styles.demoGrip} {...meta.dragHandleProps}>
                                            <Icon size="sm">
                                                <GripVertical />
                                            </Icon>
                                        </span>
                                    ) : null}
                                    <span className={styles.demoTitle}>{panel.data.title}</span>
                                    <div className={styles.demoActions}>
                                        <IconButton
                                            label="Split right"
                                            onClick={() => {
                                                meta.split("horizontal", {
                                                    kind: "document",
                                                    summary: "Split created side-by-side from caller header.",
                                                    title: `Panel ${meta.panelCount + 1}`,
                                                });
                                            }}
                                            size="sm"
                                        >
                                            <Columns2 />
                                        </IconButton>
                                        <IconButton
                                            label="Split down"
                                            onClick={() => {
                                                meta.split("vertical", {
                                                    kind: "terminal",
                                                    summary: "Split created below from caller header.",
                                                    title: `Panel ${meta.panelCount + 1}`,
                                                });
                                            }}
                                            size="sm"
                                        >
                                            <Rows2 />
                                        </IconButton>
                                        {meta.canClose ? (
                                            <IconButton label="Close panel" onClick={meta.close} size="sm">
                                                <X />
                                            </IconButton>
                                        ) : null}
                                    </div>
                                </header>
                                <ScrollArea label={panel.data.title}>
                                    <div className={styles.demoBody}>
                                        <span className={styles.panelKind}>{panel.data.kind.toUpperCase()}</span>
                                        <p className={styles.panelBodyText}>{panel.data.summary}</p>
                                    </div>
                                </ScrollArea>
                            </section>
                        )}
                    />
                </div>
            </div>
        </div>
    );
}

const meta = {
    args: {
        defaultLayout: createSplitLayout(SAMPLE_ITEMS[0]!),
        renderPanel: () => <div />,
    },
    component: SplitLayout<SamplePanelData>,
    title: "Components/SplitLayout",
} satisfies Meta<typeof SplitLayout<SamplePanelData>>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Demonstrates caller-owned sidebar composition, multi-panel splitting, closing, and edge docking. */
export const MultiPanelSplit: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);

        await expect(canvas.getByText("2 active panel(s)")).toBeVisible();
        await expect(canvas.getByRole("complementary", { name: "Explorer" })).toBeVisible();

        // Focus shifts when interacting with the first panel.
        const firstLeaf = canvasElement.querySelector('[data-split-panel-id="story-panel-1"]');
        const secondLeaf = canvasElement.querySelector('[data-split-panel-id="story-panel-2"]');
        if (!(firstLeaf instanceof HTMLElement) || !(secondLeaf instanceof HTMLElement)) {
            throw new Error("Expected initial split leaves");
        }
        await userEvent.click(within(firstLeaf).getByText("Architecture Notes"));
        await waitFor(async () => {
            await expect(firstLeaf).toHaveAttribute("data-focused", "true");
        });

        // Split the focused panel horizontally and close one panel afterwards.
        const splitRightButtons = canvas.getAllByRole("button", { name: "Split right" });
        await userEvent.click(splitRightButtons[0]!);
        await waitFor(async () => {
            await expect(canvas.getByText("3 active panel(s)")).toBeVisible();
        });

        const closeButtons = canvas.getAllByRole("button", { name: "Close panel" });
        await userEvent.click(closeButtons[0]!);
        await waitFor(async () => {
            await expect(canvas.getByText("2 active panel(s)")).toBeVisible();
        });

        // Dragging an explorer item onto a leaf's right edge docks it as a new split.
        const activeLeaf = canvasElement.querySelector("[data-split-panel-id]");
        if (!(activeLeaf instanceof HTMLElement)) {
            throw new Error("Expected leaf container");
        }
        const rect = activeLeaf.getBoundingClientRect();
        const externalTransfer = new DataTransfer();
        externalTransfer.setData(EXTERNAL_ITEM_MIME, "2");

        activeLeaf.dispatchEvent(
            new DragEvent("dragover", {
                bubbles: true,
                cancelable: true,
                clientX: rect.right - 8,
                clientY: rect.top + rect.height / 2,
                dataTransfer: externalTransfer,
            }),
        );
        await waitFor(async () => {
            const overlay = canvasElement.querySelector('[data-zone="right"]');
            await expect(overlay).toBeInTheDocument();
        });

        activeLeaf.dispatchEvent(
            new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                clientX: rect.right - 8,
                clientY: rect.top + rect.height / 2,
                dataTransfer: externalTransfer,
            }),
        );
        await waitFor(async () => {
            await expect(canvas.getByText("3 active panel(s)")).toBeVisible();
        });

        // Dragging one panel onto the center of another panel swaps them in place.
        const leaves = [...canvasElement.querySelectorAll<HTMLElement>("[data-split-panel-id]")];
        const sourceLeaf = leaves[0]!;
        const targetLeaf = leaves[1]!;
        const sourceId = sourceLeaf.dataset["splitPanelId"]!;
        const sourceTitle = within(sourceLeaf).getByText(/.+/, { selector: `.${styles.demoTitle}` }).textContent;
        const targetRect = targetLeaf.getBoundingClientRect();
        const panelTransfer = new DataTransfer();
        panelTransfer.setData(SPLIT_PANEL_DRAG_MIME, sourceId);

        targetLeaf.dispatchEvent(
            new DragEvent("dragover", {
                bubbles: true,
                cancelable: true,
                clientX: targetRect.left + targetRect.width / 2,
                clientY: targetRect.top + targetRect.height / 2,
                dataTransfer: panelTransfer,
            }),
        );
        await waitFor(async () => {
            const overlay = canvasElement.querySelector('[data-zone="center"]');
            await expect(overlay).toBeInTheDocument();
        });

        targetLeaf.dispatchEvent(
            new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                clientX: targetRect.left + targetRect.width / 2,
                clientY: targetRect.top + targetRect.height / 2,
                dataTransfer: panelTransfer,
            }),
        );
        await waitFor(async () => {
            await expect(within(targetLeaf).getByText(sourceTitle)).toBeVisible();
        });
    },
    render: () => <SplitLayoutDemo />,
};
