import { registerSW } from "virtual:pwa-register";

import { Logger } from "@/core/logger";
import { showInfo, toastManager } from "@/core/toast";

const PWA_UPDATE_TOAST_ID = "pwa-update-available";
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Register the service worker and surface available updates through the shared toast stack.
 *
 * Returns a cleanup callback that detaches the visibility-based update listener.
 */
export function registerPwaUpdater(): () => void {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
        return () => undefined;
    }

    let activeRegistration: ServiceWorkerRegistration | undefined;
    let lastCheckMs = Date.now();
    let updating = false;

    const applyUpdate = registerSW({
        onNeedRefresh() {
            Logger.info("New Pivia version available");
            showInfo({
                action: {
                    label: "Reload",
                    onClick: () => {
                        if (updating) {
                            return;
                        }
                        updating = true;
                        toastManager.close(PWA_UPDATE_TOAST_ID);
                        void applyUpdate().catch((error: unknown) => {
                            updating = false;
                            Logger.warn("Failed to apply service worker update", error);
                        });
                    },
                },
                description: "A new version of Pivia is ready.",
                id: PWA_UPDATE_TOAST_ID,
                timeout: 0,
                title: "Update available",
            });
        },
        onOfflineReady() {
            Logger.info("App cached for offline launch");
        },
        onRegisteredSW(_swUrl, registration) {
            activeRegistration = registration;
        },
        onRegisterError(error: unknown) {
            Logger.warn("Service worker registration failed", error);
        },
    });

    const checkForUpdates = (): void => {
        if (document.visibilityState !== "visible" || activeRegistration === undefined) {
            return;
        }
        const now = Date.now();
        if (now - lastCheckMs < UPDATE_CHECK_INTERVAL_MS) {
            return;
        }
        lastCheckMs = now;
        void activeRegistration.update().catch((error: unknown) => {
            Logger.debug("Service worker update check failed", error);
        });
    };

    document.addEventListener("visibilitychange", checkForUpdates);
    return () => {
        document.removeEventListener("visibilitychange", checkForUpdates);
    };
}
