import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";

import "@/shared/styles/token.css";
import "@/shared/styles/reset.css";
import "@/shared/styles/global.css";
import "@/shared/styles/fonts/google-sans.css";
import "@/shared/styles/fonts/newsreader.css";
import "@/shared/styles/fonts/jetbrains-mono.css";
import { AppProviders } from "@/app/providers";
import { router } from "@/app/router";
import { installViewportMetrics, registerPwaUpdater } from "@/core/pwa";

installViewportMetrics();
registerPwaUpdater();

const container = document.getElementById("root");
if (container === null) {
    throw new Error("The #root element is missing from index.html");
}

createRoot(container).render(
    <StrictMode>
        <AppProviders>
            <RouterProvider router={router} />
        </AppProviders>
    </StrictMode>,
);
