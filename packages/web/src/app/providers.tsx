import { createContext, type ReactElement, type ReactNode, useCallback, useContext, useState } from "react";

import { toastManager } from "@/core/toast";
import { ConnectionProvider } from "@/features/connection";
import { ToastProvider } from "@components/Toast";

import { type AppServices, createAppServices } from "./services";

const AppServicesContext = createContext<AppServices | null>(null);

/** Props for {@link AppProviders}. */
export interface AppProvidersProps {
    readonly autoRestore?: boolean | undefined;
    readonly children: ReactNode;
    /** Optional isolated infrastructure services for Storybook stories and component tests. */
    readonly services?: AppServices | undefined;
}

/**
 * Mount the application's long-lived infrastructure services, root {@link ConnectionProvider},
 * and single {@link ToastProvider}.
 */
export function AppProviders({ autoRestore, children, services }: AppProvidersProps): ReactElement {
    const [resolved] = useState<AppServices>(() => services ?? createAppServices());

    const handleSessionCleared = useCallback(() => {
        void resolved.cache.clearAll().catch(() => {});
    }, [resolved]);

    return (
        <AppServicesContext value={resolved}>
            <ConnectionProvider
                autoRestore={autoRestore}
                bindClient={resolved.bindConnection}
                client={resolved.client}
                onSessionCleared={handleSessionCleared}
            >
                <ToastProvider position="top-center" toastManager={toastManager}>
                    {children}
                </ToastProvider>
            </ConnectionProvider>
        </AppServicesContext>
    );
}

/** Read the active {@link AppServices} inside `src/app/` containers. */
export function useAppServices(): AppServices {
    const services = useContext(AppServicesContext);
    if (services === null) {
        throw new Error("useAppServices must be used inside <AppProviders>.");
    }
    return services;
}
