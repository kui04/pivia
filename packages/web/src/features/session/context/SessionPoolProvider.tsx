import type { HostId, SessionId } from "@pivia/protocol";

import { createContext, type ReactElement, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import type { PiviaClient } from "@/core/api";
import type { SessionCache } from "@/core/cache";

import type { SessionClient, SessionPoolIndexState } from "../store/types";

import { createSessionPool, type SessionPool } from "../store";

/** Narrow transport surface required by a managed {@link SessionPoolProvider}. */
export type SessionPoolProviderClient = Pick<PiviaClient, "subscribeSession"> & SessionClient;

/** Props for {@link SessionPoolProvider} using an externally supplied {@link SessionPool} (tests/stories). */
export interface SessionPoolProviderInjectedProps {
    readonly children: ReactNode;
    readonly pool: SessionPool;
}

/** Props for {@link SessionPoolProvider} owning a host-scoped {@link SessionPool}. */
export interface SessionPoolProviderManagedProps {
    readonly cache?: SessionCache | undefined;
    readonly children: ReactNode;
    readonly client: SessionPoolProviderClient;
    readonly hostId: HostId;
    readonly onSessionReplaced?: ((prevSessionId: SessionId, nextSessionId: SessionId) => void) | undefined;
    readonly pool?: undefined;
}

/** Props for {@link SessionPoolProvider}. */
export type SessionPoolProviderProps = SessionPoolProviderInjectedProps | SessionPoolProviderManagedProps;

const SessionPoolContext = createContext<null | SessionPool>(null);

/**
 * Provide a host-scoped {@link SessionPool} and its reactive {@link SessionPoolIndexState}.
 *
 * Mount inside the connected phase (keyed by `hostId`) so host switches and disconnects dispose
 * all pooled session stores cleanly.
 */
export function SessionPoolProvider(props: SessionPoolProviderProps): ReactElement {
    const managed = props.pool === undefined ? props : null;
    const onSessionReplaced = managed?.onSessionReplaced;
    const onSessionReplacedRef = useRef(onSessionReplaced);
    useEffect(() => {
        onSessionReplacedRef.current = onSessionReplaced;
    }, [onSessionReplaced]);

    const [resolved] = useState<SessionPool>(() =>
        props.pool !== undefined
            ? props.pool
            : createSessionPool({
                  cache: props.cache,
                  client: props.client,
              }),
    );

    const client = managed?.client;
    const hostId = managed?.hostId;

    useEffect(() => {
        if (client === undefined || hostId === undefined) {
            return;
        }

        const unsubscribeReplaced = resolved.subscribeReplaced((prevSessionId, nextSessionId) => {
            onSessionReplacedRef.current?.(prevSessionId, nextSessionId);
        });
        const unsubscribeSession = client.subscribeSession((message) => {
            resolved.handleStreamMessage(message);
        });
        resolved.setActiveHost(hostId);

        return () => {
            unsubscribeSession();
            unsubscribeReplaced();
            resolved.dispose();
        };
    }, [client, hostId, resolved]);

    return <SessionPoolContext value={resolved}>{props.children}</SessionPoolContext>;
}

/** Access the host-scoped {@link SessionPool} from {@link SessionPoolProvider}. */
export function useSessionPool(): SessionPool {
    const pool = useContext(SessionPoolContext);
    if (pool === null) {
        throw new Error("Session pool hooks must be used inside <SessionPoolProvider>.");
    }
    return pool;
}

/** Subscribe to a derived slice of {@link SessionPoolIndexState} inside {@link SessionPoolProvider}. */
export function useSessionPoolIndex<T>(selector: (state: SessionPoolIndexState) => T): T {
    return useStore(useSessionPool().index, selector);
}
