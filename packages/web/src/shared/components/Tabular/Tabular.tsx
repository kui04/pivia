import type { ComponentPropsWithoutRef, ReactElement } from "react";

import { cn } from "@/shared/utils";

import styles from "./Tabular.module.css";

/** Props of {@link Tabular}. */
export type TabularProps =
    | ({ as: "data" } & ComponentPropsWithoutRef<"data">)
    | ({ as: "time" } & ComponentPropsWithoutRef<"time">)
    | ({ as?: "span" | undefined } & ComponentPropsWithoutRef<"span">);

/** Element tag supported by {@link Tabular}. */
export type TabularTag = "data" | "span" | "time";

/**
 * Renders numbers, live timers, counts, and timestamps with fixed-width tabular figures
 * in the active proportional sans font so changing digits never shift layout.
 */
export function Tabular(props: TabularProps): ReactElement {
    switch (props.as) {
        case "data": {
            const { as: tag, className, ...rest } = props;
            void tag;
            return <data {...rest} className={cn(styles.root, className)} />;
        }
        case "time": {
            const { as: tag, className, ...rest } = props;
            void tag;
            return <time {...rest} className={cn(styles.root, className)} />;
        }
        default: {
            const { as: tag, className, ...rest } = props;
            void tag;
            return <span {...rest} className={cn(styles.root, className)} />;
        }
    }
}
