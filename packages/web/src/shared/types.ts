import type { SessionId } from "@pivia/protocol";
import type { DragEvent, DragEventHandler } from "react";

/** Workspace-owned panel header chrome metadata and callbacks shared between Workspace, SessionPanel, and Topbar. */
export interface PanelHeaderChromeProps {
    readonly closing?: boolean | undefined;
    readonly draggable?: boolean | undefined;
    readonly focused?: boolean | undefined;
    readonly headingLevel?: 1 | 2 | undefined;
    readonly onClosePanel?: (() => void) | undefined;
    readonly onCompactSession?: ((id: SessionId) => void) | undefined;
    readonly onCopySessionId?: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly onDetachSession?: ((id: SessionId) => void) | undefined;
    readonly onDragEnd?: DragEventHandler<HTMLElement> | undefined;
    readonly onDragStart?: ((event: DragEvent<HTMLElement>) => void) | undefined;
    readonly onReattachSession?: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly onRenameSession?: ((id: SessionId) => void) | undefined;
    readonly onToggleSidebar: () => void;
    readonly panelCount?: number | undefined;
    readonly session?: null | PanelSessionInfo | undefined;
    readonly showSidebarToggle?: boolean | undefined;
    readonly sidebarExpanded: boolean;
    readonly sidebarHasPopup?: boolean | undefined;
}

/** Minimal session identity shared across workspace split panels, session panels, and topbars. */
export interface PanelSessionInfo {
    readonly cwd: string;
    readonly id: SessionId;
    readonly title: string;
}
