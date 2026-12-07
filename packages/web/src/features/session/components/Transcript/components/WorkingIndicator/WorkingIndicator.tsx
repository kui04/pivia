import type { ReactElement } from "react";

import { LoadingIndicator } from "@components";

import { cn } from "@/shared/utils";

import styles from "./WorkingIndicator.module.css";

/** Props of {@link WorkingIndicator}. */
export interface WorkingIndicatorProps {
    readonly className?: string | undefined;
    readonly label: string;
    readonly size?: number | undefined;
}

/** Active-turn status row pairing the decorative {@link LoadingIndicator} with a live status label. */
export function WorkingIndicator({ className, label, size = 16 }: WorkingIndicatorProps): ReactElement {
    return (
        <div className={cn(styles.root, className)} role="status">
            <span aria-hidden="true" className={styles.indicator}>
                <LoadingIndicator kind="working" size={size} status="loading" />
            </span>
            <span className={styles.label}>{label}</span>
        </div>
    );
}
