import { createContext, useContext } from "react";
import { useStore } from "zustand";

import type { ConnectionStore } from "../store";
import type { ConnectionActions, ConnectionState } from "../store/types";

/** React 19 context providing a {@link ConnectionStore} instance to the connection subtree. */
export const ConnectionContext = createContext<ConnectionStore | null>(null);

/** Access stable {@link ConnectionActions} inside {@link ConnectionContext} without state subscription. */
export function useConnectionActions(): ConnectionActions {
    return useConnectionContext().actions;
}

/** Subscribe to a derived slice of {@link ConnectionState} inside {@link ConnectionContext}. */
export function useConnectionStore<T>(selector: (state: ConnectionState) => T): T {
    return useStore(useConnectionContext().store, selector);
}

/**
 * Access the underlying vanilla {@link ConnectionStore} `store` handle for imperative reads or
 * subscriptions (for example, wrapping phase transitions in `startViewTransition`).
 */
export function useConnectionStoreApi(): ConnectionStore["store"] {
    return useConnectionContext().store;
}

function useConnectionContext(): ConnectionStore {
    const context = useContext(ConnectionContext);
    if (context === null) {
        throw new Error("Connection hooks must be used inside <ConnectionContext>.");
    }
    return context;
}
