import type { ReactElement } from "react";

import styles from "./PlaceholderPage.module.css";

/** Temporary page that proves the entry point, router and styles load. */
export function PlaceholderPage(): ReactElement {
    return (
        <main className={styles.root}>
            <h1 className={styles.title}>Pivia</h1>
            <p className={styles.description}>The web rewrite starts here.</p>
        </main>
    );
}
