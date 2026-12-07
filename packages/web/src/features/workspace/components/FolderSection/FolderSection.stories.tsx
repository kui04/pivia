import type { Meta, StoryObj } from "@storybook/react-vite";

import { type ReactElement, useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import type { SidebarFolderSection } from "../../store";
import type { SessionRowActions } from "../SessionRow";

import { FolderSection, type FolderSectionProps } from "./FolderSection";

const NOW_MS = 1_700_000_000_000;

const SAMPLE_FOLDER: SidebarFolderSection = {
    collapsed: false,
    cwd: "/home/dev/pivia-rewrite",
    label: "pivia-rewrite",
    sessions: [
        {
            attachedClients: 1,
            createdAtMs: NOW_MS - 5 * 60_000,
            cwd: "/home/dev/pivia-rewrite",
            id: "s-1",
            named: true,
            pinned: false,
            runtimeState: "idle",
            selected: true,
            title: "Build workspace sidebar",
        },
        {
            attachedClients: 0,
            createdAtMs: NOW_MS - 42 * 60_000,
            cwd: "/home/dev/pivia-rewrite",
            id: "s-2",
            named: false,
            pinned: false,
            runtimeState: "idle",
            selected: false,
            title: "Verify protocol schema compatibility",
        },
    ],
};

const ROW_ACTIONS: SessionRowActions = {
    onAttach: fn(),
    onClone: fn(),
    onCopyId: fn(),
    onDetach: fn(),
    onRename: fn(),
    onSelect: fn(),
    onSplit: fn(),
    onTogglePin: fn(),
};

function FolderSectionHarness(props: FolderSectionProps): ReactElement {
    const [collapsed, setCollapsed] = useState(props.folder.collapsed);

    return (
        <FolderSection
            {...props}
            folder={{ ...props.folder, collapsed }}
            onToggle={() => {
                setCollapsed((prev) => !prev);
                props.onToggle();
            }}
        />
    );
}

const meta = {
    args: {
        attachedIds: new Set(["s-1"]),
        canSplitColumn: true,
        canSplitRow: true,
        collapsible: true,
        folder: SAMPLE_FOLDER,
        nowMs: NOW_MS,
        onNewSession: fn(),
        onToggle: fn(),
        rowActions: ROW_ACTIONS,
    },
    component: FolderSectionHarness,
    decorators: [
        (Story) => (
            <div
                style={{ background: "var(--color-surface-container)", inlineSize: "18rem", padding: "var(--space-8)" }}
            >
                <Story />
            </div>
        ),
    ],
    title: "Features/Workspace/FolderSection",
} satisfies Meta<FolderSectionProps>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        const toggle = canvas.getByRole("button", { name: /^pivia-rewrite/ });

        const createButton = canvas.getByRole("button", { name: "New session in pivia-rewrite" });
        await expect(canvas.getByRole("button", { name: /Build workspace sidebar/ })).toBeVisible();
        await expect(createButton).not.toBeVisible();
        await userEvent.tab();
        await waitFor(async () => {
            await expect(createButton).toBeVisible();
        });
        await userEvent.click(createButton);
        await expect(args.onNewSession).toHaveBeenCalledWith("/home/dev/pivia-rewrite");

        await userEvent.click(toggle);
        await expect(args.onToggle).toHaveBeenCalledTimes(1);
        await waitFor(async () => {
            await expect(canvas.queryByRole("button", { name: /Build workspace sidebar/ })).not.toBeInTheDocument();
        });

        await userEvent.click(toggle);
        await waitFor(async () => {
            await expect(canvas.getByRole("button", { name: /Build workspace sidebar/ })).toBeVisible();
        });
    },
};

export const InitiallyCollapsed: Story = {
    args: {
        folder: {
            ...SAMPLE_FOLDER,
            collapsed: true,
        },
    },
};
