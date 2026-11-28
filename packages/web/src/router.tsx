import { createBrowserRouter } from "react-router";

import { PlaceholderPage } from "@/pages/PlaceholderPage";

/**
 * The route table.
 *
 * A data router must not live in React state, so this module creates the one instance at load
 * and `main.tsx` only passes it to `RouterProvider`.
 */
export const router = createBrowserRouter([
    {
        path: "/",
        Component: PlaceholderPage,
    },
]);
