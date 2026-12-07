import { createHashRouter } from "react-router";

import { App } from "./App";

/**
 * The route table.
 *
 * A data router must not live in React state, so this module creates the one instance at load
 * and `main.tsx` only passes it to `RouterProvider`. Hash routing keeps static GitHub Pages
 * deployments working across deep links without server-side rewrites.
 */
export const router = createHashRouter([
    {
        Component: App,
        path: "/",
    },
]);
