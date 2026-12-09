import type { SessionId } from "@pivia/protocol";

import { createContext, type ReactElement, type ReactNode, useContext, useEffect } from "react";
import { useStore } from "zustand";

import type { SessionStore } from "../store";
import type { SessionActions, SessionData } from "../store/types";

import { useSessionPool } from "./SessionPoolContext";

/** Props for {@link SessionProvider}. */
export type SessionProviderProps = SessionProviderInjectedProps | SessionProviderPoolProps;

/** Props for {@link SessionProvider} using an externally supplied {@link SessionStore} (tests/stories). */
interface SessionProviderInjectedProps {
    readonly children: ReactNode;
    readonly store: SessionStore;
}

/** Props for {@link SessionProvider} binding a pooled session from {@link SessionPoolContext}. */
interface SessionProviderPoolProps {
    readonly children: ReactNode;
    readonly fallback?: ReactNode | undefined;
    readonly sessionId: SessionId;
    readonly store?: undefined;
}

const SessionContext = createContext<null | SessionStore>(null);

/**
 * Bind one {@link SessionStore} to a panel subtree.
 *
 * Pass `store` directly in tests and Storybook stories to render standalone without
 * `SessionPoolContext`, or pass `sessionId` inside `SessionPoolContext` to attach the pooled
 * store and retain panel visibility while mounted.
 */
export function SessionProvider(props: SessionProviderProps): ReactElement {
    if (props.store !== undefined) {
        return <SessionContext value={props.store}>{props.children}</SessionContext>;
    }
    return (
        <PoolBoundSessionProvider fallback={props.fallback} sessionId={props.sessionId}>
            {props.children}
        </PoolBoundSessionProvider>
    );
}

/** Access stable {@link SessionActions} inside {@link SessionProvider} without state subscription. */
export function useSessionActions(): SessionActions {
    return useSessionContext().actions;
}

/** Subscribe to a derived slice of {@link SessionData} inside {@link SessionProvider}. */
export function useSessionStore<T>(selector: (state: SessionData) => T): T {
    return useStore(useSessionContext().store, selector);
}

function PoolBoundSessionProvider({
    children,
    fallback,
    sessionId,
}: {
    readonly children: ReactNode;
    readonly fallback?: ReactNode | undefined;
    readonly sessionId: SessionId;
}): ReactElement {
    const pool = useSessionPool();
    const store = useStore(pool.index, () => pool.getStore(sessionId));

    useEffect(() => {
        return pool.retainVisibility(sessionId);
    }, [pool, sessionId]);

    if (store === null) {
        return <>{fallback ?? null}</>;
    }

    return <SessionContext value={store}>{children}</SessionContext>;
}

function useSessionContext(): SessionStore {
    const context = useContext(SessionContext);
    if (context === null) {
        throw new Error("Session hooks must be used inside <SessionProvider>.");
    }
    return context;
}
