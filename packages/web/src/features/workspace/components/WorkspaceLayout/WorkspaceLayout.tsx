import { Drawer } from "@components";
import { type ReactElement, type ReactNode } from "react";

import { useMediaQuery } from "@/shared/hooks";
import { cn } from "@/shared/utils";

import styles from "./WorkspaceLayout.module.css";

/** Breakpoint below which the desktop sidebar collapses into a swipeable left drawer. */
export const WORKSPACE_NARROW_MEDIA_QUERY = "(max-width: 720px)";

/** Props for {@link WorkspaceLayout}. */
export interface WorkspaceLayoutProps {
    readonly children: ReactNode;
    readonly className?: string | undefined;
    readonly onSidebarOpenChange: (open: boolean) => void;
    readonly sidebar: ReactNode;
    readonly sidebarLabel?: string | undefined;
    readonly sidebarOpen: boolean;
}

/**
 * Responsive workspace shell: a collapsible desktop sidebar (or left {@link Drawer} on narrow
 * viewports) beside the main workspace column.
 */
export function WorkspaceLayout({
    children,
    className,
    onSidebarOpenChange,
    sidebar,
    sidebarLabel = "Sessions",
    sidebarOpen,
}: WorkspaceLayoutProps): ReactElement {
    const isNarrow = useMediaQuery(WORKSPACE_NARROW_MEDIA_QUERY);

    return (
        <div className={cn(styles.root, className)}>
            {isNarrow ? (
                <Drawer label={sidebarLabel} onOpenChange={onSidebarOpenChange} open={sidebarOpen} side="left">
                    {sidebar}
                </Drawer>
            ) : (
                <aside
                    aria-hidden={sidebarOpen ? undefined : true}
                    aria-label={sidebarLabel}
                    className={styles.sidebar}
                    data-open={sidebarOpen}
                    inert={!sidebarOpen}
                >
                    {sidebar}
                </aside>
            )}
            <main className={styles.main}>{children}</main>
        </div>
    );
}
