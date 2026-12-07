import type { LucideIcon } from "lucide-react";

import { Icon } from "@components";
import { memo, type ReactElement, type ReactNode } from "react";

import { cn } from "@/shared/utils";

import styles from "./Notice.module.css";

/** Props of {@link Notice}. */
export interface NoticeProps {
    readonly children: ReactNode;
    readonly className?: string | undefined;
    readonly icon?: LucideIcon | undefined;
    readonly live?: "alert" | "status" | undefined;
    readonly tone?: NoticeTone | undefined;
    readonly warningIcon?: boolean | undefined;
}

/** Severity of a transcript notice. */
export type NoticeTone = "error" | "status";

function NoticeInner({
    children,
    className,
    icon: LeadingIcon,
    live,
    tone = "status",
    warningIcon = false,
}: NoticeProps): ReactElement {
    return (
        <div className={cn(styles.notice, className)} data-tone={tone} role={live}>
            {LeadingIcon !== undefined ? (
                <Icon className={styles.icon} data-tone={warningIcon ? "warning" : undefined} size="no-container">
                    <LeadingIcon strokeWidth={1.75} />
                </Icon>
            ) : null}
            <span className={styles.text}>{children}</span>
        </div>
    );
}

/** Memoized inline or footer transcript notice line. */
export const Notice = memo(NoticeInner);
