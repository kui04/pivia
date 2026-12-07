import type { ComponentProps, ReactElement } from "react";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { ChevronRight, Ellipsis } from "lucide-react";

import { cn } from "@/shared/utils";

import { Icon } from "../Icon";
import { VisuallyHidden } from "../VisuallyHidden";
import styles from "./Breadcrumb.module.css";

export type BreadcrumbEllipsisProps = useRender.ComponentProps<"span">;

export type BreadcrumbItemProps = ComponentProps<"li">;

export type BreadcrumbLinkProps = useRender.ComponentProps<"a">;

export type BreadcrumbListProps = ComponentProps<"ol">;

export type BreadcrumbPageProps = ComponentProps<"span">;

export type BreadcrumbProps = ComponentProps<"nav">;

export type BreadcrumbSeparatorProps = ComponentProps<"li">;

/** Root navigation landmark for a hierarchical path trail. */
export function Breadcrumb({ "aria-label": ariaLabel = "Breadcrumb", ...props }: BreadcrumbProps): ReactElement {
    return <nav aria-label={ariaLabel} data-slot="breadcrumb" {...props} />;
}

/**
 * Collapsed ancestor segment placeholder. Pass `render={<button type="button" />}` (or compose as
 * a menu trigger) when clicking expands the hidden items.
 */
export function BreadcrumbEllipsis({ children, className, render, ...props }: BreadcrumbEllipsisProps): ReactElement {
    const content = children ?? (
        <>
            <Icon size="sm">
                <Ellipsis />
            </Icon>
            <VisuallyHidden>More</VisuallyHidden>
        </>
    );

    return useRender({
        defaultTagName: "span",
        props: mergeProps<"span">(
            {
                children: content,
                className: cn(styles.ellipsis, className),
            },
            props,
        ),
        render,
        state: {
            slot: "breadcrumb-ellipsis",
        },
    });
}

/** One entry (`<li>`) inside {@link BreadcrumbList}. */
export function BreadcrumbItem({ className, ...props }: BreadcrumbItemProps): ReactElement {
    return <li className={cn(styles.item, className)} data-slot="breadcrumb-item" {...props} />;
}

/**
 * Interactive ancestor segment. Uses Base UI `useRender` so callers can swap the default `<a>` for
 * a `<button type="button">` or router link via `render`.
 */
export function BreadcrumbLink({ className, render, ...props }: BreadcrumbLinkProps): ReactElement {
    return useRender({
        defaultTagName: "a",
        props: mergeProps<"a">(
            {
                className: cn(styles.link, className),
            },
            props,
        ),
        render,
        state: {
            slot: "breadcrumb-link",
        },
    });
}

/** Ordered list (`<ol>`) aligning breadcrumb items and separators along a horizontal flow. */
export function BreadcrumbList({ className, ...props }: BreadcrumbListProps): ReactElement {
    return <ol className={cn(styles.list, className)} data-slot="breadcrumb-list" {...props} />;
}

/** Terminal segment representing the active location (`aria-current="page"`). */
export function BreadcrumbPage({ className, ...props }: BreadcrumbPageProps): ReactElement {
    return <span aria-current="page" className={cn(styles.page, className)} data-slot="breadcrumb-page" {...props} />;
}

/** Visual divider between consecutive {@link BreadcrumbItem} elements, defaulting to a chevron. */
export function BreadcrumbSeparator({ children, className, ...props }: BreadcrumbSeparatorProps): ReactElement {
    return (
        <li aria-hidden="true" className={cn(styles.separator, className)} data-slot="breadcrumb-separator" {...props}>
            {children ?? (
                <Icon glyphSize={12} size="no-container">
                    <ChevronRight />
                </Icon>
            )}
        </li>
    );
}
