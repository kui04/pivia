import type { ReactElement, ReactNode } from "react";

import { Drawer as BaseDrawer } from "@base-ui/react/drawer";

import { cn } from "@/shared/utils";

import styles from "./Drawer.module.css";
import { DrawerContentContext } from "./useInsideDrawer";

export type DrawerProps = {
    /** The panel content. */
    children: ReactNode;
    /** Styles the panel. */
    className?: string | undefined;
    /** Accessible name of the panel, which has no visible title of its own. */
    label: string;
    /** Called when the user closes it with the backdrop, a swipe, Escape or a close control. */
    onOpenChange: (open: boolean) => void;
    /** Whether the drawer is open. */
    open: boolean;
    /** The edge it slides from. Defaults to the left edge. */
    side?: DrawerSide;
};

/** The edge a drawer slides from; bottom sheets swipe down to dismiss. */
export type DrawerSide = "bottom" | "left" | "right";

/**
 * An edge-anchored panel built on Base UI Drawer.
 *
 * Base UI owns the modal focus trap, the scroll lock, Escape, focus return and the swipe gesture,
 * so a narrow screen gets the behaviour of a dialog without a second implementation. The drawer
 * stays modal: the page behind it is inert until it closes. Base UI focuses the panel on open,
 * which keeps the mobile virtual keyboard closed; a disabled primary action is skipped by the tab order,
 * so the first Tab reaches the first usable control.
 *
 * The portal stays mounted while the drawer is closed, so content such as a list keeps its search
 * text and scroll position across a close and a reopen. Base UI hides the panel and its backdrop
 * from the accessibility tree while it is closed.
 *
 * The panel sits above the software keyboard with the `--kb-inset` the rest of the app reads, and
 * its swipe direction follows `side`, so it always leaves towards the edge it entered from. The
 * portal is outside the safe-area padding of `#root`, so the viewport adds the system insets
 * itself, keeps the larger of the top safe area and `--vv-offset-top`, and keeps the larger of
 * the bottom safe area and `--kb-inset`.
 */
export function Drawer({ children, className, label, onOpenChange, open, side = "left" }: DrawerProps): ReactElement {
    const swipeDirection = side === "bottom" ? "down" : side;

    return (
        <BaseDrawer.Root onOpenChange={onOpenChange} open={open} swipeDirection={swipeDirection}>
            <BaseDrawer.Portal keepMounted>
                <BaseDrawer.Backdrop className={styles.backdrop} data-slot="drawer-backdrop" />
                <BaseDrawer.Viewport className={styles.viewport} data-side={side} data-slot="drawer-viewport">
                    <BaseDrawer.Popup
                        aria-label={label}
                        className={cn(styles.popup, className)}
                        data-side={side}
                        data-slot="drawer"
                    >
                        <BaseDrawer.Content className={styles.content} data-slot="drawer-content">
                            <DrawerContentContext.Provider value>{children}</DrawerContentContext.Provider>
                        </BaseDrawer.Content>
                    </BaseDrawer.Popup>
                </BaseDrawer.Viewport>
            </BaseDrawer.Portal>
        </BaseDrawer.Root>
    );
}
