import type { Meta, StoryObj } from "@storybook/react-vite";

import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import type { NormalizedHost } from "@/core/api";

import { createMemoryStateStorage } from "@/core/storage";

import { ConnectionProvider } from "../../context";
import {
    type ConnectionState,
    type ConnectionStatus,
    type ConnectionStore,
    createConnectionStore,
    type SavedHost,
} from "../../store";
import { ConnectGate } from "./ConnectGate";

interface ConnectGateStoryArgs {
    readonly onClearError: () => void;
    readonly onConnect: (rawAddress: string, password?: string) => void;
    readonly onRemoveRecentHost: (httpBaseUrl: string) => void;
    readonly recentHosts: readonly SavedHost[];
    readonly status: Exclude<ConnectionStatus, { readonly phase: "connected" }>;
}

const DEMO_HOST: NormalizedHost = {
    httpBaseUrl: "https://my-mac.tail123.ts.net",
    wsUrl: "wss://my-mac.tail123.ts.net/ws",
};

function ConnectGateHarness(args: ConnectGateStoryArgs) {
    const [store] = useState(() => createStoryConnectionStore(args));
    return (
        <ConnectionProvider store={store}>
            <ConnectGate />
        </ConnectionProvider>
    );
}

function createStoryConnectionStore(args: ConnectGateStoryArgs): ConnectionStore {
    const initial: ConnectionState = {
        lastHostUrl: null,
        recentHosts: args.recentHosts,
        status: args.status,
    };
    const created = createConnectionStore({
        client: {
            authStatus: () => Promise.resolve({ authenticated: false, authRequired: false }),
            connectSocket: () => {},
            disconnectSocket: () => {},
            health: () => Promise.resolve({ hostId: "demo", status: "ok", version: "0.1.0" }),
            login: () => Promise.resolve({ authenticated: true, token: "demo" }),
            logout: () => Promise.resolve({ authenticated: false }),
        },
        storage: createMemoryStateStorage(),
    });
    created.store.setState(initial);

    return {
        actions: {
            ...created.actions,
            clearError: args.onClearError,
            connectToHost: (rawAddress, password) => {
                args.onConnect(rawAddress, password);
                return Promise.resolve();
            },
            removeRecentHost: args.onRemoveRecentHost,
        },
        store: created.store,
    };
}

const meta = {
    args: {
        onClearError: fn(),
        onConnect: fn(),
        onRemoveRecentHost: fn(),
        recentHosts: [],
        status: { phase: "idle" },
    },
    argTypes: {
        onClearError: { control: false },
        onConnect: { control: false },
        onRemoveRecentHost: { control: false },
    },
    component: ConnectGate,
    parameters: {
        layout: "fullscreen",
    },
    render: (args) => <ConnectGateHarness {...args} />,
    title: "Features/Connection/ConnectGate",
} satisfies Meta<ConnectGateStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Idle: Story = {
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        const hostInput = canvas.getByLabelText("Server address");
        const passwordInput = canvas.getByLabelText("Password");
        const toggle = canvas.getByRole("button", { name: "Show password" });

        await expect(passwordInput).toHaveAttribute("type", "password");
        await userEvent.click(toggle);
        await expect(passwordInput).toHaveAttribute("type", "text");

        await userEvent.type(hostInput, "localhost:3141");
        await userEvent.type(passwordInput, "startup-pw");
        await userEvent.click(canvas.getByRole("button", { name: "Connect" }));
        await expect(args.onConnect).toHaveBeenCalledWith("localhost:3141", "startup-pw");
    },
};

export const IdleWithSuggestions: Story = {
    args: {
        recentHosts: [
            { httpBaseUrl: "http://localhost:3141", lastConnectedAtMs: 2000, token: "tok" },
            { httpBaseUrl: "https://my-mac.tail123.ts.net", lastConnectedAtMs: 1000 },
        ],
    },
    play: async ({ args, canvasElement }) => {
        const canvas = within(canvasElement);
        const portal = within(canvasElement.ownerDocument.body);

        await userEvent.click(canvas.getByLabelText("Server address"));
        const removeButton = await portal.findByRole("button", { name: "Remove http://localhost:3141" });
        await userEvent.click(removeButton);
        await expect(args.onRemoveRecentHost).toHaveBeenCalledWith("http://localhost:3141");

        await userEvent.click(await portal.findByText("https://my-mac.tail123.ts.net"));
        await expect(canvas.getByLabelText("Server address")).toHaveValue("https://my-mac.tail123.ts.net");
    },
};

export const Connecting: Story = {
    args: {
        status: {
            host: DEMO_HOST,
            phase: "connecting",
        },
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByLabelText("Server address")).toBeDisabled();
        await expect(canvas.getByLabelText("Password")).toBeDisabled();
        await expect(canvas.getByRole("button", { name: "Show password" })).toBeDisabled();
        await expect(canvas.getByRole("button", { name: "Connecting..." })).toBeDisabled();
    },
};
