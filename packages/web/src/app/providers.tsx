import { createContext, type ReactElement, type ReactNode, useContext, useState } from "react";

import { toastManager } from "@/core/toast";
import { ConnectionContext } from "@/features/connection";
import { SessionPoolContext } from "@/features/session";
import { WorkspaceContext } from "@/features/workspace";
import { ToastProvider } from "@components/Toast";

import { type AppRuntime, getAppRuntime } from "./runtime";

const AppRuntimeContext = createContext<AppRuntime | null>(null);

/** Props for {@link AppProviders}. */
export interface AppProvidersProps {
    readonly children: ReactNode;
    /** Optional isolated runtime for Storybook stories and component tests. */
    readonly runtime?: AppRuntime | undefined;
}

/**
 * Mount the application's standalone {@link AppRuntime}, React 19 feature Contexts,
 * and single {@link ToastProvider}.
 */
export function AppProviders({ children, runtime }: AppProvidersProps): ReactElement {
    const [resolved] = useState<AppRuntime>(() => runtime ?? getAppRuntime());

    return (
        <AppRuntimeContext value={resolved}>
            <ConnectionContext value={resolved.connection}>
                <WorkspaceContext value={resolved.workspace}>
                    <SessionPoolContext value={resolved.sessionPool}>
                        <ToastProvider position="top-center" toastManager={toastManager}>
                            {children}
                        </ToastProvider>
                    </SessionPoolContext>
                </WorkspaceContext>
            </ConnectionContext>
        </AppRuntimeContext>
    );
}

/** Read the active {@link AppRuntime} inside `src/app/` containers. */
export function useAppRuntime(): AppRuntime {
    const runtime = useContext(AppRuntimeContext);
    if (runtime === null) {
        throw new Error("useAppRuntime must be used inside <AppProviders>.");
    }
    return runtime;
}
