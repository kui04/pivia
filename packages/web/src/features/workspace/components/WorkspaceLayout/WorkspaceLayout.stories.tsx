import type { Meta, StoryObj } from "@storybook/react-vite";

import { createSplitLayout, IconButton, SplitLayout, type SplitLayoutState } from "@components";
import { Columns2, PanelLeft, Rows2, X } from "lucide-react";
import { type ReactElement, useCallback, useRef, useState } from "react";
import { expect, userEvent, within } from "storybook/test";

import { WorkspaceLayout } from "./WorkspaceLayout";
import styles from "./WorkspaceLayout.stories.module.css";

interface WorkspaceLayoutStoryArgs {
    readonly initialSidebarOpen?: boolean;
}

function WorkspaceLayoutHarness({ initialSidebarOpen = true }: WorkspaceLayoutStoryArgs): ReactElement {
    const [sidebarOpen, setSidebarOpen] = useState(initialSidebarOpen);
    const panelCounterRef = useRef(1);
    const [layout, setLayout] = useState<SplitLayoutState<string>>(() =>
        createSplitLayout("Panel 1", { createId: () => "panel-1" }),
    );

    const nextPanelTitle = useCallback((): string => {
        panelCounterRef.current += 1;
        return `Panel ${panelCounterRef.current}`;
    }, []);

    const firstPanelId = (function findFirst(node: SplitLayoutState<string>["root"]): string {
        return node.kind === "panel" ? node.id : findFirst(node.first);
    })(layout.root);

    return (
        <WorkspaceLayout
            className={styles.frame}
            onSidebarOpenChange={setSidebarOpen}
            sidebar={
                <div className={styles.sidebarSkeleton}>
                    <div className={styles.sidebarHeader}>
                        <strong>Sessions</strong>
                    </div>
                    <div aria-hidden="true" className={styles.sidebarBlocks}>
                        <div className={styles.sidebarBlock} />
                        <div className={styles.sidebarBlock} />
                        <div className={styles.sidebarBlock} />
                    </div>
                    <div className={styles.sidebarFooter}>Sidebar slot</div>
                </div>
            }
            sidebarOpen={sidebarOpen}
        >
            <SplitLayout
                layout={layout}
                onLayoutChange={setLayout}
                renderPanel={(panel, meta) => {
                    const isPrimary = panel.id === firstPanelId;
                    const Heading = isPrimary ? "h1" : "h2";
                    return (
                        <section aria-label={panel.data} className={styles.panelSkeleton}>
                            <header className={styles.panelHeader}>
                                {isPrimary ? (
                                    <IconButton
                                        aria-expanded={sidebarOpen}
                                        label={sidebarOpen ? "Hide sessions" : "Show sessions"}
                                        onClick={() => {
                                            setSidebarOpen((open) => !open);
                                        }}
                                        size="sm"
                                        type="button"
                                    >
                                        <PanelLeft />
                                    </IconButton>
                                ) : null}
                                <Heading className={styles.panelTitle}>{panel.data}</Heading>
                                <div className={styles.panelActions}>
                                    <IconButton
                                        disabled={!meta.canSplitRow}
                                        label={`Split ${panel.data} horizontally`}
                                        onClick={() => {
                                            meta.split("horizontal", nextPanelTitle());
                                        }}
                                        size="sm"
                                        type="button"
                                    >
                                        <Columns2 />
                                    </IconButton>
                                    <IconButton
                                        disabled={!meta.canSplitColumn}
                                        label={`Split ${panel.data} vertically`}
                                        onClick={() => {
                                            meta.split("vertical", nextPanelTitle());
                                        }}
                                        size="sm"
                                        type="button"
                                    >
                                        <Rows2 />
                                    </IconButton>
                                    {meta.canClose ? (
                                        <IconButton
                                            label={`Close ${panel.data}`}
                                            onClick={meta.close}
                                            size="sm"
                                            type="button"
                                        >
                                            <X />
                                        </IconButton>
                                    ) : null}
                                </div>
                            </header>
                            <div className={styles.panelStage}>
                                <p className={styles.panelStageTitle}>{panel.data}</p>
                                <p className={styles.panelStageHint}>Transcript stage placeholder</p>
                            </div>
                            <div className={styles.panelComposerBand}>
                                <div className={styles.panelComposerBox}>Composer band placeholder</div>
                            </div>
                        </section>
                    );
                }}
            />
        </WorkspaceLayout>
    );
}

const meta = {
    args: {
        initialSidebarOpen: true,
    },
    component: WorkspaceLayoutHarness,
    parameters: {
        layout: "fullscreen",
    },
    title: "Features/Workspace/WorkspaceLayout",
} satisfies Meta<WorkspaceLayoutStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const DesktopSkeleton: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        const sidebar = canvas.getByLabelText("Sessions");
        await expect(sidebar).toHaveAttribute("data-open", "true");

        await userEvent.click(canvas.getByRole("button", { name: "Hide sessions" }));
        await expect(sidebar).toHaveAttribute("data-open", "false");

        await userEvent.click(canvas.getByRole("button", { name: "Show sessions" }));
        await expect(sidebar).toHaveAttribute("data-open", "true");

        await userEvent.click(canvas.getByRole("button", { name: "Split Panel 1 horizontally" }));
        await expect(canvas.getByRole("heading", { name: "Panel 2" })).toBeVisible();
    },
};

export const SidebarCollapsed: Story = {
    args: {
        initialSidebarOpen: false,
    },
};
