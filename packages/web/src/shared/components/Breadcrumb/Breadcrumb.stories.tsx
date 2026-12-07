import type { Meta, StoryObj } from "@storybook/react-vite";

import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { Menu, MenuItem } from "../Menu";
import {
    Breadcrumb,
    BreadcrumbEllipsis,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "./Breadcrumb";

const meta = {
    component: Breadcrumb,
    title: "Components/Breadcrumb",
} satisfies Meta<typeof Breadcrumb>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Basic: Story = {
    render: () => (
        <Breadcrumb>
            <BreadcrumbList>
                <BreadcrumbItem>
                    <BreadcrumbLink href="#home">Home</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                    <BreadcrumbLink href="#workspace">Workspace</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                    <BreadcrumbPage>pivia-rewrite</BreadcrumbPage>
                </BreadcrumbItem>
            </BreadcrumbList>
        </Breadcrumb>
    ),
};

export const WithEllipsisMenu: Story = {
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole("button", { name: "Collapsed folders" }));
        await waitFor(async () => {
            await expect(screen.getByRole("menuitem", { name: "Users" })).toBeVisible();
        });
    },
    render: () => {
        const onSelect = fn<(path: string) => void>();
        return (
            <Breadcrumb>
                <BreadcrumbList>
                    <BreadcrumbItem>
                        <Menu
                            trigger={
                                <BreadcrumbEllipsis render={<button aria-label="Collapsed folders" type="button" />} />
                            }
                        >
                            <MenuItem
                                onClick={() => {
                                    onSelect("/");
                                }}
                            >
                                /
                            </MenuItem>
                            <MenuItem
                                onClick={() => {
                                    onSelect("/Users");
                                }}
                            >
                                Users
                            </MenuItem>
                            <MenuItem
                                onClick={() => {
                                    onSelect("/Users/dev");
                                }}
                            >
                                dev
                            </MenuItem>
                        </Menu>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                        <BreadcrumbLink
                            render={
                                <button
                                    onClick={() => {
                                        onSelect("/Users/dev/work");
                                    }}
                                    type="button"
                                />
                            }
                        >
                            work
                        </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                        <BreadcrumbPage>pivia-rewrite</BreadcrumbPage>
                    </BreadcrumbItem>
                </BreadcrumbList>
            </Breadcrumb>
        );
    },
};
