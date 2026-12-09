import { createContext, useContext } from "react";
import { useStore } from "zustand";

import type { SessionPool } from "../store";
import type { SessionPoolIndexState } from "../store/types";

/** React 19 context providing a {@link SessionPool} instance and its reactive index store. */
export const SessionPoolContext = createContext<null | SessionPool>(null);

/** Access the active {@link SessionPool} from {@link SessionPoolContext}. */
export function useSessionPool(): SessionPool {
    const pool = useContext(SessionPoolContext);
    if (pool === null) {
        throw new Error("Session pool hooks must be used inside <SessionPoolContext>.");
    }
    return pool;
}

/** Subscribe to a derived slice of {@link SessionPoolIndexState} inside {@link SessionPoolContext}. */
export function useSessionPoolIndex<T>(selector: (state: SessionPoolIndexState) => T): T {
    return useStore(useSessionPool().index, selector);
}
