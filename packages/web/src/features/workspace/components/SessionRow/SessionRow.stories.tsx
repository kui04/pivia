import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, userEvent, within } from "storybook/test";

import type { SessionRowView } from "../../store";

import { SessionRow, type SessionRowActions, type SessionRowProps } from "./SessionRow";

const NOW_MS = 1_700_000_000_000;

function makeRow(overrides: Partial<SessionRowView> = {}): SessionRowView {
    return {
        attachedClients: 0,
        createdAtMs: NOW_MS - 12 * 60_000,
        cwd: "/home/dev/pivia-rewrite",
        id: "session-1",
        named: true,
        pinned: false,
        runtimeState: "idle",
        selected: false,
        title: "Refactor workspace sidebar",
        ...overrides,
    };
}

const DEFAULT_ACTIONS: SessionRowActions = {
    onAttach: fn(),
    onClone: fn(),
    onCopyId: fn(),
    onDetach: fn(),
    onRename: fn(),
    onSelect: fn(),
    onSplit: fn(),
    onTogglePin: fn(),
};

const meta = {
    args: {
        actions: DEFAULT_ACTIONS,
        canSplitColumn: true,
        canSplitRow: true,
        locallyAttached: false,
        needsInput: false,
        nowMs: NOW_MS,
        session: makeRow(),
    },
    component: SessionRow,
    decorators: [
        (Story) => (
            <div
                style={{ background: "var(--color-surface-container)", inlineSize: "18rem", padding: "var(--space-8)" }}
            >
                <Story />
            </div>
        ),
    ],
    title: "Features/Workspace/SessionRow",
} satisfies Meta<SessionRowProps>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        const portal = within(canvasElement.ownerDocument.body);

        await userEvent.click(canvas.getByRole("button", { name: /Refactor workspace sidebar/ }));
        await expect(args.actions.onSelect).toHaveBeenCalledWith("session-1");

        await userEvent.click(canvas.getByRole("button", { name: "Pin session" }));
        await expect(args.actions.onTogglePin).toHaveBeenCalledWith("session-1");

        await userEvent.click(canvas.getByRole("button", { name: "Session actions" }));
        await expect(await portal.findByRole("menuitem", { name: "Attach" })).not.toHaveAttribute(
            "aria-disabled",
            "true",
        );
        await expect(await portal.findByRole("menuitem", { name: "Detach" })).toHaveAttribute("aria-disabled", "true");
        await userEvent.click(await portal.findByRole("menuitem", { name: "Rename" }));
        await expect(args.actions.onRename).toHaveBeenCalledWith("session-1");
    },
    render: (args) => (
        <ul>
            <SessionRow {...args} />
        </ul>
    ),
};

export const States: Story = {
    render: (args) => (
        <ul style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <SessionRow
                {...args}
                locallyAttached
                session={makeRow({ attachedClients: 1, id: "s-idle", selected: true, title: "Selected named session" })}
            />
            <SessionRow
                {...args}
                session={makeRow({
                    createdAtMs: NOW_MS - 3 * 3_600_000,
                    id: "s-preview",
                    named: false,
                    title: "Implement the sidebar session row without copying Pi SDK types",
                })}
            />
            <SessionRow
                {...args}
                locallyAttached
                session={makeRow({ attachedClients: 1, id: "s-attached", title: "Attached idle session" })}
            />
            <SessionRow
                {...args}
                locallyAttached
                session={makeRow({
                    attachedClients: 1,
                    id: "s-streaming",
                    runtimeState: "streaming",
                    title: "Streaming assistant reply",
                })}
            />
            <SessionRow
                {...args}
                locallyAttached
                needsInput
                session={makeRow({
                    attachedClients: 1,
                    id: "s-input",
                    runtimeState: "streaming",
                    title: "Waiting for extension input",
                })}
            />
            <SessionRow
                {...args}
                session={makeRow({ id: "s-closing", runtimeState: "closing", title: "Closing session" })}
            />
        </ul>
    ),
};
