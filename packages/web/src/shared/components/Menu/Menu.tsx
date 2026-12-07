import type { ComponentProps, ReactElement, ReactNode } from "react";

import { Menu as BaseMenu } from "@base-ui/react/menu";

import { cn } from "@/shared/utils";

import { Icon } from "../Icon";
import { ScrollArea } from "../ScrollArea";
import styles from "./Menu.module.css";

export type MenuItemProps = {
    className?: string | undefined;
    /** Uses the error role for an action that is destructive. */
    destructive?: boolean;
    /** Decorative glyph or icon element. It is wrapped in Icon's 16px box. */
    icon?: ReactNode;
    /** Visual keyboard shortcut. It is hidden from the accessible name. */
    shortcut?: string;
} & BaseItemProps;

export type MenuProps = {
    /** Alignment along the trigger or anchor. Defaults to "start". */
    align?: PositionerProps["align"];
    /** Optional explicit positioning anchor for triggerless controlled menus. */
    anchor?: PositionerProps["anchor"];
    children: ReactNode;
    /** Class on the popup, which is portaled outside the trigger's layout. */
    className?: string | undefined;
    /** Side of the trigger or anchor the popup opens on. Defaults to "bottom". */
    side?: PositionerProps["side"];
    /** Gap between the trigger and the popup in px. Defaults to 4. */
    sideOffset?: number;
    /**
     * Element that opens the menu. It must forward DOM props and its ref to a
     * native button; IconButton does. Omit when positioning via `anchor` and controlled `open`.
     */
    trigger?: ReactElement | undefined;
} & Omit<ComponentProps<typeof BaseMenu.Root>, "children">;

export type MenuSeparatorProps = {
    className?: string | undefined;
} & BaseSeparatorProps;

type BaseItemProps = Omit<ComponentProps<typeof BaseMenu.Item>, "className">;

type BaseSeparatorProps = Omit<ComponentProps<typeof BaseMenu.Separator>, "className">;

type PositionerProps = ComponentProps<typeof BaseMenu.Positioner>;

/**
 * A dropdown action menu built on Base UI Menu. The caller supplies the trigger;
 * the portal, positioner, popup, items and separators use the design tokens.
 * Base UI owns keyboard navigation, typeahead, collision handling, the open
 * state and focus return. The menu is modal by default, as in Base UI.
 */
export function Menu({
    align = "start",
    anchor,
    children,
    className,
    side = "bottom",
    sideOffset = 4,
    trigger,
    ...props
}: MenuProps) {
    return (
        <BaseMenu.Root {...props}>
            {trigger === undefined ? null : <BaseMenu.Trigger render={trigger} />}
            <BaseMenu.Portal>
                <BaseMenu.Positioner
                    align={align}
                    anchor={anchor}
                    className={styles.positioner}
                    side={side}
                    sideOffset={sideOffset}
                >
                    <BaseMenu.Popup className={cn(styles.popup, className)} data-slot="menu-popup">
                        <ScrollArea
                            contentClassName={styles.content}
                            viewportClassName={styles.viewport}
                            viewportTabIndex={-1}
                        >
                            {children}
                        </ScrollArea>
                    </BaseMenu.Popup>
                </BaseMenu.Positioner>
            </BaseMenu.Portal>
        </BaseMenu.Root>
    );
}

/**
 * A command in the menu. When any item in the same menu has an icon, the
 * leading slot stays reserved across all items so labels align on one x;
 * iconless menus collapse the slot. Base UI renders the item as a `menuitem`,
 * handles activation and closes the menu on click by default.
 */
export function MenuItem({ children, className, destructive = false, icon, shortcut, ...props }: MenuItemProps) {
    return (
        <BaseMenu.Item
            className={cn(styles.item, destructive && styles.destructive, className)}
            data-slot="menu-item"
            {...props}
        >
            <span aria-hidden="true" className={styles.itemIcon}>
                {icon === undefined ? null : <Icon size="no-container">{icon}</Icon>}
            </span>
            <span className={styles.itemLabel}>{children}</span>
            {shortcut === undefined ? null : (
                <kbd aria-hidden="true" className={styles.shortcut}>
                    {shortcut}
                </kbd>
            )}
        </BaseMenu.Item>
    );
}

export function MenuSeparator({ className, ...props }: MenuSeparatorProps) {
    return <BaseMenu.Separator className={cn(styles.separator, className)} data-slot="menu-separator" {...props} />;
}
