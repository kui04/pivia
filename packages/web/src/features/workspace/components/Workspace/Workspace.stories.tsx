import type { SessionId, SessionSummary } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { IconButton } from "@components";
import { PanelLeft, X } from "lucide-react";
import { type ReactElement, useCallback, useRef, useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { createMemoryStateStorage } from "@/core/storage";

import { WorkspaceContext } from "../../context";
import { createWorkspaceStore, type WorkspaceStore } from "../../store";
import { Workspace, type WorkspacePanelRenderContext, type WorkspaceProps } from "./Workspace";
import styles from "./Workspace.stories.module.css";

const NOW_MS = 1_700_000_000_000;
const HOST_ID = "host-demo";

const SAMPLE_SESSIONS: readonly SessionSummary[] = [
    {
        attachedClients: 1,
        createdAtMs: NOW_MS - 5 * 60_000,
        cwd: "/home/dev/pivia-rewrite",
        firstMessage: "Implement the workspace sidebar",
        id: "s-1",
        name: "Sidebar UI rewrite",
        runtimeState: "streaming",
    },
    {
        attachedClients: 0,
        createdAtMs: NOW_MS - 45 * 60_000,
        cwd: "/home/dev/pivia-rewrite",
        firstMessage: "Audit protocol contract",
        id: "s-2",
        name: null,
        runtimeState: "idle",
    },
];

function createStoryWorkspaceStore(): WorkspaceStore {
    const created = createWorkspaceStore({ storage: createMemoryStateStorage() });
    created.store.setState({
        collapsedFolders: [],
        hostId: HOST_ID,
        pinsByHost: { [HOST_ID]: ["s-1"] },
        query: "",
        sessions: SAMPLE_SESSIONS,
        sync: { kind: "live", updatedAtMs: NOW_MS },
    });
    return created;
}

function renderPlaceholderPanel(panel: WorkspacePanelRenderContext): ReactElement {
    const panelTitle = panel.header.session?.title ?? "No session selected";
    const Heading = panel.header.headingLevel === 1 ? "h1" : "h2";

    return (
        <section aria-label={panelTitle} className={styles.panel}>
            <header className={styles.panelHeader}>
                {panel.header.showSidebarToggle ? (
                    <IconButton
                        aria-expanded={panel.header.sidebarExpanded}
                        aria-haspopup={panel.header.sidebarHasPopup ? "dialog" : undefined}
                        label={panel.header.sidebarExpanded ? "Hide sessions" : "Show sessions"}
                        onClick={panel.header.onToggleSidebar}
                        size="sm"
                        type="button"
                    >
                        <PanelLeft />
                    </IconButton>
                ) : null}
                <Heading className={styles.panelTitle}>{panelTitle}</Heading>
                {panel.header.onClosePanel === undefined ? null : (
                    <div className={styles.panelActions}>
                        <IconButton
                            label={`Close ${panelTitle}`}
                            onClick={panel.header.onClosePanel}
                            size="sm"
                            type="button"
                        >
                            <X />
                        </IconButton>
                    </div>
                )}
            </header>
            <div className={styles.panelStage}>
                <p className={styles.stageTitle}>{panelTitle}</p>
                <p className={styles.stageText}>
                    {panel.sessionId === null
                        ? "Select a session from the sidebar to preview it here."
                        : `Selected session: ${panel.sessionId}`}
                </p>
            </div>
            <div className={styles.composerBand}>
                <div className={styles.composerPlaceholder}>Composer placeholder</div>
            </div>
        </section>
    );
}

function WorkspaceHarness(props: WorkspaceProps) {
    const [store] = useState(createStoryWorkspaceStore);
    return (
        <WorkspaceContext value={store}>
            <div style={{ blockSize: "100dvb" }}>
                <Workspace {...props} />
            </div>
        </WorkspaceContext>
    );
}

const createSessionStub: WorkspaceProps["onCreateSession"] = () => Promise.resolve("s-created");

const cloneSessionStub: NonNullable<WorkspaceProps["onCloneSession"]> = () => Promise.resolve("s-cloned");

const renameSessionStub: NonNullable<WorkspaceProps["onRenameSession"]> = () => Promise.resolve();

const listDirectoriesStub: WorkspaceProps["onListDirectories"] = (path) =>
    Promise.resolve({
        directories: ["packages", "docs"],
        parent: "/home/dev",
        path: path ?? "/home/dev/pivia-rewrite",
        truncated: false,
    });

const meta = {
    args: {
        attachedIds: new Set(["s-1"]),
        nowMs: NOW_MS,
        onAttachSession: fn(),
        onCloneSession: fn(cloneSessionStub),
        onCreateSession: fn(createSessionStub),
        onDetachSession: fn(),
        onListDirectories: fn(listDirectoriesStub),
        onRenameSession: fn(renameSessionStub),
        renderPanel: renderPlaceholderPanel,
    },
    component: WorkspaceHarness,
    parameters: {
        layout: "fullscreen",
    },
    title: "Features/Workspace/Workspace",
} satisfies Meta<WorkspaceProps>;

export default meta;

type Story = StoryObj<typeof meta>;

async function ensureSidebarVisible(canvasElement: HTMLElement): Promise<void> {
    const showButton = within(canvasElement).queryByRole("button", { name: "Show sessions" });
    if (showButton !== null) {
        await userEvent.click(showButton);
    }
}

export const Default: Story = {
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("heading", { name: "No session selected" })).toBeVisible();

        await ensureSidebarVisible(canvasElement);
        const sessionButton = await screen.findByRole("button", { name: /Sidebar UI rewrite/ });
        await waitFor(() => expect(sessionButton).toBeVisible());
        await userEvent.click(sessionButton);
        await expect(canvas.getByRole("heading", { name: "Sidebar UI rewrite" })).toBeVisible();

        await ensureSidebarVisible(canvasElement);
        const actionsTriggers = await screen.findAllByRole("button", { name: "Session actions" });
        const firstTrigger = actionsTriggers[0];
        if (firstTrigger === undefined) {
            throw new Error("Expected at least one Session actions trigger");
        }
        await waitFor(() => expect(firstTrigger.closest("[data-starting-style]")).toBeNull());
        const rowSelect = firstTrigger.closest("li")?.querySelector("button");
        if (rowSelect instanceof HTMLElement) {
            // Switch input modality to keyboard so focusing the row activates :focus-visible and reveals .actions.
            await userEvent.keyboard("{Tab}");
            rowSelect.focus();
        }
        await waitFor(() => expect(firstTrigger).toBeVisible());
        await userEvent.click(firstTrigger);
        await userEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

        const renameDialog = await screen.findByRole("dialog", { name: "Rename session" });
        const dialogUi = within(renameDialog);
        const nameInput = dialogUi.getByLabelText("Session name");
        await userEvent.clear(nameInput);
        await userEvent.type(nameInput, "  Renamed in workspace  ");
        await userEvent.click(dialogUi.getByRole("button", { name: "Save" }));

        await expect(args.onRenameSession).toHaveBeenCalledWith("s-1", "Renamed in workspace");
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename session" })).not.toBeInTheDocument(), {
            timeout: 2500,
        });
    },
};

function ReplacedSessionHarness(props: WorkspaceProps) {
    const listenerRef = useRef<((prevSessionId: SessionId, nextSessionId: SessionId) => void) | null>(null);
    const subscribeSessionReplaced = useCallback(
        (listener: (prevSessionId: SessionId, nextSessionId: SessionId) => void) => {
            listenerRef.current = listener;
            return () => {
                if (listenerRef.current === listener) {
                    listenerRef.current = null;
                }
            };
        },
        [],
    );

    return (
        <WorkspaceHarness
            {...props}
            renderPanel={(panel) => {
                const title = panel.header.session?.title ?? "No session selected";
                const Heading = panel.header.headingLevel === 1 ? "h1" : "h2";
                return (
                    <section aria-label={title} style={{ padding: "1rem" }}>
                        {panel.header.showSidebarToggle ? (
                            <button
                                aria-expanded={panel.header.sidebarExpanded}
                                aria-haspopup={panel.header.sidebarHasPopup ? "dialog" : undefined}
                                onClick={panel.header.onToggleSidebar}
                                type="button"
                            >
                                {panel.header.sidebarExpanded ? "Hide sessions" : "Show sessions"}
                            </button>
                        ) : null}
                        <Heading>{title}</Heading>
                        <p>{panel.sessionId ?? "none"}</p>
                        {panel.sessionId === "s-1" ? (
                            <button
                                onClick={() => {
                                    listenerRef.current?.("s-1", "s-2");
                                }}
                                type="button"
                            >
                                Simulate replacement
                            </button>
                        ) : null}
                    </section>
                );
            }}
            subscribeSessionReplaced={subscribeSessionReplaced}
        />
    );
}

export const CustomPanelRenderer: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByRole("heading", { name: "No session selected" })).toBeVisible();

        await ensureSidebarVisible(canvasElement);
        const sessionButton = await screen.findByRole("button", { name: /Sidebar UI rewrite/ });
        await waitFor(() => expect(sessionButton).toBeVisible());
        await userEvent.click(sessionButton);
        await expect(canvas.getByRole("heading", { name: "Sidebar UI rewrite" })).toBeVisible();

        await userEvent.click(canvas.getByRole("button", { name: "Simulate replacement" }));
        await expect(canvas.getByRole("heading", { name: "Audit protocol contract" })).toBeVisible();
        await expect(canvas.getByText("s-2")).toBeVisible();
    },
    render: (args) => <ReplacedSessionHarness {...args} />,
};
