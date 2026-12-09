import { createContext, useContext } from "react";
import { useStore } from "zustand";

import type { WorkspaceStore } from "../store";
import type { WorkspaceActions, WorkspaceState } from "../store/types";

/** React 19 context providing a {@link WorkspaceStore} instance to the workspace subtree. */
export const WorkspaceContext = createContext<null | WorkspaceStore>(null);

/** Access stable {@link WorkspaceActions} inside {@link WorkspaceContext} without state subscription. */
export function useWorkspaceActions(): WorkspaceActions {
    return useWorkspaceContext().actions;
}

/** Subscribe to a derived slice of {@link WorkspaceState} inside {@link WorkspaceContext}. */
export function useWorkspaceStore<T>(selector: (state: WorkspaceState) => T): T {
    return useStore(useWorkspaceContext().store, selector);
}

function useWorkspaceContext(): WorkspaceStore {
    const context = useContext(WorkspaceContext);
    if (context === null) {
        throw new Error("Workspace hooks must be used inside <WorkspaceContext>.");
    }
    return context;
}
