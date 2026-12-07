import type { ReactElement } from "react";

import styles from "./PickerMenu.module.css";

/** Label for one option row, truncated to a single line. */
export function PickerOptionLabel({
    children,
    title,
}: {
    readonly children: string;
    /** Tooltip for a label whose full value does not fit. */
    readonly title?: string | undefined;
}): ReactElement {
    return (
        <span className={styles.optionLabel} title={title}>
            {children}
        </span>
    );
}

/** Empty-result panel inside a picker menu. */
export function PickerStatus({ message }: { readonly message: string }): ReactElement {
    return (
        <div className={styles.statusBox}>
            <p className={styles.statusText}>{message}</p>
        </div>
    );
}
