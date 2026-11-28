import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";

import "@/styles/token.css";
import "@/styles/reset.css";
import "@/styles/global.css";
import "@/styles/fonts/google-sans.css";
import "@/styles/fonts/newsreader.css";
import "@/styles/fonts/jetbrains-mono.css";

import { ToastProvider } from "@components/Toast";
import { toastManager } from "@/lib/toast";

import { router } from "./router";

const container = document.getElementById("root");
if (container === null) {
    throw new Error("The #root element is missing from index.html");
}

createRoot(container).render(
    <StrictMode>
        <ToastProvider toastManager={toastManager} position="top-center">
            <RouterProvider router={router} />
        </ToastProvider>
    </StrictMode>,
);
