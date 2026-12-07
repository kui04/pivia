export {
    type ActiveSessionBadge,
    buildSidebarModel,
    collectKnownCwds,
    compareSessions,
    folderLabel,
    type SessionRowStatus,
    sessionRowStatus,
    type SessionRowView,
    type SessionTitle,
    sessionTitle,
    type SidebarFolderSection,
    type SidebarModel,
    type SidebarModelInput,
} from "./projection";
export { createWorkspaceStore, type WorkspaceStore } from "./store";
export type { CatalogSyncStatus, PinsByHost, WorkspaceActions, WorkspaceState } from "./types";
