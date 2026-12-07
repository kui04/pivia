import type { SessionSummary } from "@pivia/protocol";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { createMemoryStateStorage } from "@/core/storage";

import { WorkspaceProvider } from "../../context";
import { type CatalogSyncStatus, createWorkspaceStore, type WorkspaceStore } from "../../store";
import { Sidebar, type SidebarProps } from "./Sidebar";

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
        createdAtMs: NOW_MS - 35 * 60_000,
        cwd: "/home/dev/pivia-rewrite",
        firstMessage: "Verify protocol schema compatibility across packages",
        id: "s-2",
        name: null,
        runtimeState: "idle",
    },
    {
        attachedClients: 0,
        createdAtMs: NOW_MS - 3 * 3_600_000,
        cwd: "/home/dev/notes",
        firstMessage: "Draft architecture checklist",
        id: "s-3",
        name: "Architecture notes",
        runtimeState: "idle",
    },
];

interface SidebarStoryArgs extends SidebarProps {
    readonly initialSessions: readonly SessionSummary[];
    readonly initialSync: CatalogSyncStatus;
}

function createStoryWorkspaceStore(sessions: readonly SessionSummary[], sync: CatalogSyncStatus): WorkspaceStore {
    const created = createWorkspaceStore({ storage: createMemoryStateStorage() });
    created.store.setState({
        collapsedFolders: [],
        hostId: HOST_ID,
        pinsByHost: { [HOST_ID]: ["s-1"] },
        query: "",
        sessions,
        sync,
    });
    return created;
}

function SidebarHarness({ initialSessions, initialSync, ...props }: SidebarStoryArgs): ReactElement {
    const [store] = useState(() => createStoryWorkspaceStore(initialSessions, initialSync));
    return (
        <WorkspaceProvider store={store}>
            <div style={{ blockSize: "34rem", inlineSize: "18rem" }}>
                <Sidebar {...props} />
            </div>
        </WorkspaceProvider>
    );
}

const meta = {
    args: {
        attachedIds: new Set(["s-1"]),
        canSplitColumn: true,
        canSplitRow: true,
        initialSessions: SAMPLE_SESSIONS,
        initialSync: { kind: "live", updatedAtMs: NOW_MS },
        needsInputIds: new Set(),
        nowMs: NOW_MS,
        onAttachSession: fn(),
        onCloneSession: fn(),
        onCopySessionId: fn(),
        onDetachSession: fn(),
        onNewSession: fn(),
        onOpenSettings: fn(),
        onRenameSession: fn(),
        onSelectSession: fn(),
        onSplitSession: fn(),
        selectedSessionId: "s-1",
    },
    component: SidebarHarness,
    parameters: {
        layout: "centered",
    },
    title: "Features/Workspace/Sidebar",
} satisfies Meta<SidebarStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);

        await expect(canvas.getByRole("heading", { name: "Pinned" })).toBeVisible();
        await expect(canvas.getByRole("heading", { name: /pivia-rewrite/ })).toBeVisible();

        await userEvent.click(canvas.getByRole("button", { name: "Search" }));
        const input = canvas.getByRole("searchbox", { name: "Search sessions" });
        await userEvent.type(input, "Architecture");
        await expect(canvas.getByRole("button", { name: /Architecture notes/ })).toBeVisible();
        await expect(canvas.queryByRole("button", { name: /Sidebar UI rewrite/ })).not.toBeInTheDocument();

        await userEvent.click(canvas.getByRole("button", { name: "Close search" }));
        await expect(canvas.getByRole("button", { name: /Sidebar UI rewrite/ })).toBeVisible();

        await userEvent.click(canvas.getByRole("button", { name: "New session" }));
        await expect(args.onNewSession).toHaveBeenCalledTimes(1);
    },
};

export const Loading: Story = {
    args: {
        initialSessions: [],
        initialSync: { kind: "idle" },
    },
};

export const Empty: Story = {
    args: {
        initialSessions: [],
        initialSync: { kind: "live", updatedAtMs: NOW_MS },
    },
};
