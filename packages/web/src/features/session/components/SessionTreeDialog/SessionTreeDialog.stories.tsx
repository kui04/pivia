import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import type { CachedSessionEntry } from "@/core/cache";

import { SessionTreeDialog, type SessionTreeDialogProps } from "./SessionTreeDialog";

const MULTI_BRANCH_ENTRIES: readonly CachedSessionEntry[] = [
    {
        id: "u-root",
        message: { content: "Audit sidebar and panel focus behaviour", role: "user", timestamp: 1_700_000_001_000 },
        parentId: null,
        timestamp: "2026-01-01T09:00:01.000Z",
        type: "message",
    },
    {
        id: "a-root",
        message: {
            api: "anthropic-messages",
            content: [
                {
                    arguments: { path: "packages/web/src/features/workspace" },
                    id: "tc-1",
                    name: "read",
                    type: "toolCall",
                },
                { text: "Inspected sidebar tree focus and scroll area behavior.", type: "text" },
            ],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "toolUse",
            timestamp: 1_700_000_010_000,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0.01, output: 0.02, total: 0.03 },
                input: 1200,
                output: 240,
                totalTokens: 1440,
            },
        },
        parentId: "u-root",
        timestamp: "2026-01-01T09:00:10.000Z",
        type: "message",
    },
    {
        id: "t-read",
        message: {
            content: [{ text: "Loaded WorkspaceSidebar.tsx (142 lines)", type: "text" }],
            isError: false,
            role: "toolResult",
            timestamp: 1_700_000_012_000,
            toolCallId: "tc-1",
            toolName: "read",
        },
        parentId: "a-root",
        timestamp: "2026-01-01T09:00:12.000Z",
        type: "message",
    },
    {
        id: "u-fork-target",
        message: {
            content: "Split context popover and topbar overflow menu actions",
            role: "user",
            timestamp: 1_700_000_030_000,
        },
        parentId: "t-read",
        timestamp: "2026-01-01T09:00:30.000Z",
        type: "message",
    },
    {
        id: "u-side-a",
        message: {
            content: "Try flat popover grid without KPI header strip",
            role: "user",
            timestamp: 1_700_000_040_000,
        },
        parentId: "t-read",
        timestamp: "2026-01-01T09:00:40.000Z",
        type: "message",
    },
    {
        id: "a-side-a",
        message: {
            api: "anthropic-messages",
            content: [{ text: "Prototype failed responsive alignment checks on mobile viewport.", type: "text" }],
            errorMessage: "Layout overflow on 320px panel width",
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "error",
            timestamp: 1_700_000_055_000,
            usage: {
                cacheRead: 0,
                cacheWrite: 0,
                cost: { cacheRead: 0, cacheWrite: 0, input: 0.01, output: 0.01, total: 0.02 },
                input: 900,
                output: 120,
                totalTokens: 1020,
            },
        },
        parentId: "u-side-a",
        timestamp: "2026-01-01T09:00:55.000Z",
        type: "message",
    },
    {
        firstKeptEntryId: "u-fork-target",
        id: "c-main",
        parentId: "u-fork-target",
        summary: "Compacted earlier workspace audit into KPI + session dashboard layout spec",
        timestamp: "2026-01-01T09:01:05.000Z",
        tokensBefore: 184_200,
        type: "compaction",
    },
    {
        id: "a-main",
        message: {
            api: "anthropic-messages",
            content: [{ text: "Aligned Context popover edges to uniform 16px horizontal rails.", type: "text" }],
            model: "claude-sonnet-4",
            provider: "anthropic",
            role: "assistant",
            stopReason: "stop",
            timestamp: 1_700_000_090_000,
            usage: {
                cacheRead: 42_000,
                cacheWrite: 0,
                cost: { cacheRead: 0.02, cacheWrite: 0, input: 0.01, output: 0.03, total: 0.06 },
                input: 2100,
                output: 410,
                totalTokens: 44_510,
            },
        },
        parentId: "c-main",
        timestamp: "2026-01-01T09:01:30.000Z",
        type: "message",
    },
    {
        id: "l-fork-target",
        label: "topbar-spec",
        parentId: "a-main",
        targetId: "u-fork-target",
        timestamp: "2026-01-01T09:01:31.000Z",
        type: "label",
    },
    {
        id: "l-head",
        label: "milestone",
        parentId: "l-fork-target",
        targetId: "a-main",
        timestamp: "2026-01-01T09:01:32.000Z",
        type: "label",
    },
];

const meta: Meta<SessionTreeDialogProps> = {
    args: {
        branchPending: false,
        entries: MULTI_BRANCH_ENTRIES,
        leafId: "a-main",
        onBranchSession: fn(),
        onCopyEntry: fn(),
        onOpenChange: fn(),
        open: true,
        sessionTitle: "Workspace rewrite",
    },
    component: SessionTreeDialog,
    parameters: {
        layout: "centered",
    },
    title: "Features/Session/SessionTreeDialog",
};

export default meta;

type Story = StoryObj<typeof meta>;

export const MultiBranchTree: Story = {
    play: async ({ args }) => {
        const dialog = await waitFor(() => screen.getByRole("dialog"));
        const ui = within(dialog);

        await expect(ui.getByText("HEAD")).toBeInTheDocument();
        await expect(ui.getByText("#milestone")).toBeInTheDocument();
        await expect(ui.getByText("tool")).toBeInTheDocument();
        await expect(ui.getAllByRole("treeitem")).toHaveLength(8);

        const userRow = ui.getByRole("treeitem", {
            name: /Split context popover and topbar overflow menu actions/,
        });
        await userEvent.hover(userRow);
        await userEvent.click(within(userRow).getByRole("button", { name: "More actions" }));
        await userEvent.click(await waitFor(() => screen.getByRole("menuitem", { name: "Fork" })));
        await expect(args.onBranchSession).toHaveBeenCalledWith("u-fork-target", "before");
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

        await userEvent.hover(userRow);
        await userEvent.click(within(userRow).getByRole("button", { name: "More actions" }));
        await userEvent.click(await waitFor(() => screen.getByRole("menuitem", { name: "Clone" })));
        await expect(args.onBranchSession).toHaveBeenCalledWith("u-fork-target", "at");
    },
};

export const FoldAndInlineLabelPill: Story = {
    play: async () => {
        const dialog = await waitFor(() => screen.getByRole("dialog"));
        const ui = within(dialog);

        const collapseButton = ui.getAllByRole("button", { name: "Collapse branch" })[0];
        await expect(collapseButton).toBeDefined();
        if (collapseButton !== undefined) {
            await userEvent.click(collapseButton);
        }
        await expect(ui.getByRole("button", { name: /Expand branch/ })).toBeInTheDocument();

        const rootRow = ui.getByRole("treeitem", {
            name: /Audit sidebar and panel focus behaviour/,
        });
        await userEvent.hover(rootRow);
        await userEvent.click(within(rootRow).getByRole("button", { name: "More actions" }));

        const labelMenuItem = await waitFor(() => screen.getByRole("menuitem", { name: /Label/ }));
        await userEvent.click(labelMenuItem);

        // Empty Enter cancels creating a new label without persisting anything.
        const emptyInput = await waitFor(() => within(rootRow).getByRole("textbox", { name: "Bookmark label" }));
        await userEvent.type(emptyInput, "{Enter}");
        await expect(within(rootRow).queryByRole("textbox", { name: "Bookmark label" })).not.toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

        await userEvent.hover(rootRow);
        await userEvent.click(within(rootRow).getByRole("button", { name: "More actions" }));
        await userEvent.click(await waitFor(() => screen.getByRole("menuitem", { name: /Label/ })));

        const pillInput = await waitFor(() => within(rootRow).getByRole("textbox", { name: "Bookmark label" }));
        await userEvent.type(pillInput, "ready-review{Enter}");

        await waitFor(async () => {
            await expect(within(rootRow).getByText("#ready-review")).toBeInTheDocument();
        });
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

        await userEvent.click(within(rootRow).getByRole("button", { name: "More actions" }));
        await userEvent.click(await waitFor(() => screen.getByRole("menuitem", { name: /Remove label/ })));
        await waitFor(async () => {
            await expect(within(rootRow).queryByText("#ready-review")).not.toBeInTheDocument();
        });
    },
};

export const BranchPendingAndProtocolHandlers: Story = {
    args: {
        branchPending: true,
        onNavigateTree: fn(),
        onUpdateLabel: fn(),
    },
    play: async ({ args }) => {
        const dialog = await waitFor(() => screen.getByRole("dialog"));
        const ui = within(dialog);

        const rootRow = ui.getByRole("treeitem", {
            name: /Audit sidebar and panel focus behaviour/,
        });
        await userEvent.hover(rootRow);

        await userEvent.click(within(rootRow).getByRole("button", { name: "More actions" }));
        await expect(await waitFor(() => screen.getByRole("menuitem", { name: "Fork" }))).toHaveAttribute(
            "aria-disabled",
            "true",
        );
        await expect(screen.getByRole("menuitem", { name: "Clone" })).toHaveAttribute("aria-disabled", "true");

        const setHeadItem = screen.getByRole("menuitem", { name: "Set HEAD" });
        await userEvent.click(setHeadItem);
        await expect(args.onNavigateTree).toHaveBeenCalledWith("u-root");
        await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

        await userEvent.hover(rootRow);
        await userEvent.click(within(rootRow).getByRole("button", { name: "More actions" }));
        const labelItem = await waitFor(() => screen.getByRole("menuitem", { name: "Label" }));
        await userEvent.click(labelItem);

        const pillInput = await waitFor(() => within(rootRow).getByRole("textbox", { name: "Bookmark label" }));
        await userEvent.type(pillInput, "entry-point{Enter}");
        await expect(args.onUpdateLabel).toHaveBeenCalledWith("u-root", "entry-point");
    },
};
