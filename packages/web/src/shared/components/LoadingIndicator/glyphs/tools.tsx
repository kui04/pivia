import type { GlyphProps } from "./types";

import styles from "../LoadingIndicator.module.css";

const DOCUMENT =
    "M6.5 3.6H14L18.5 8.1V19.2A1.4 1.4 0 0 1 17.1 20.6H6.5A1.4 1.4 0 0 1 5.1 19.2V5A1.4 1.4 0 0 1 6.5 3.6Z";
const DOCUMENT_FOLD = "M13.8 3.8V8.2H18.2";

const LS_ROWS = [
    { delay: 0, width: 10.8, y: 6.8 },
    { delay: 0.14, width: 8.6, y: 12 },
    { delay: 0.28, width: 11.4, y: 17.2 },
] as const;

/** 8. Edit: a pen rewriting one line. */
export function EditGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d="M4.5 19.6H19.5"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.65"
                    strokeWidth="1.8"
                />
                <path
                    d="M15.4 4.8L19 8.4L9.6 17.8L5.4 18.6L6.2 14.4L15.4 4.8Z"
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeWidth="1.85"
                />
                <path
                    d="M13.2 7L16.8 10.6"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.55"
                    strokeWidth="1.6"
                />
            </>
        );
    }

    return (
        <>
            <path
                d="M4.5 19.6H19.5"
                stroke="currentColor"
                strokeLinecap="round"
                strokeOpacity="0.24"
                strokeWidth="1.8"
            />
            <path
                className={styles.editLine}
                d="M4.5 19.6H14.5"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.9"
            />
            <g className={styles.editPen}>
                <path
                    d="M15.4 4.8L19 8.4L9.6 17.8L5.4 18.6L6.2 14.4L15.4 4.8Z"
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeWidth="1.85"
                />
                <path
                    d="M13.2 7L16.8 10.6"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.45"
                    strokeWidth="1.6"
                />
            </g>
        </>
    );
}

/** 11. Find files: a radar sweep with a contact ping. */
export function FindGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <circle cx="12" cy="12" r="8.2" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.8" />
                <circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.3" />
                <path
                    d="M12 3.8V5.8M12 18.2V20.2M3.8 12H5.8M18.2 12H20.2"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.55"
                    strokeWidth="1.5"
                />
                <circle cx="12" cy="12" fill="currentColor" r="1.4" />
                <circle cx="15.6" cy="9.2" fill="currentColor" r="1.7" />
            </>
        );
    }

    return (
        <>
            <circle cx="12" cy="12" r="8.2" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.8" />
            <circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.25" />
            <path
                d="M12 3.8V5.8M12 18.2V20.2M3.8 12H5.8M18.2 12H20.2"
                stroke="currentColor"
                strokeLinecap="round"
                strokeOpacity="0.52"
                strokeWidth="1.5"
            />
            <g className={styles.findSweep}>
                <path d="M12 12L12 4.3A7.7 7.7 0 0 0 6.55 6.55Z" fill="currentColor" fillOpacity="0.18" />
                <line stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" x1="12" x2="12" y1="12" y2="4.4" />
            </g>
            <circle className={styles.findPing} cx="15.6" cy="9.2" fill="currentColor" r="1.7" />
        </>
    );
}

/** 9. Grep: text lines behind a scanning lens. */
export function GrepGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d="M4 6.8H12.5M4 17.2H10.5"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.45"
                    strokeWidth="1.8"
                />
                <path d="M4 12H11.5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
                <circle cx="14.2" cy="11.4" r="4.3" stroke="currentColor" strokeWidth="1.9" />
                <path d="M17.4 14.6L20.4 17.6" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
            </>
        );
    }

    return (
        <>
            <path
                d="M4 6.8H13.5M4 17.2H11"
                stroke="currentColor"
                strokeLinecap="round"
                strokeOpacity="0.25"
                strokeWidth="1.8"
            />
            <path
                className={styles.grepHit}
                d="M4 12H12.5"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.9"
            />
            <g className={styles.grepLens}>
                <circle cx="14.2" cy="11.4" r="4.3" stroke="currentColor" strokeWidth="1.9" />
                <path d="M17.4 14.6L20.4 17.6" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
            </g>
        </>
    );
}

/** 10. List directory: directory rows appearing one after another. */
export function LsGlyph({ status }: GlyphProps) {
    const rowClasses = [styles.lsRow, styles.lsRowMiddle, styles.lsRowLast] as const;

    return (
        <>
            {LS_ROWS.map((row, index) => (
                <g className={status === "loading" ? rowClasses[index] : undefined} key={row.y}>
                    <rect fill="currentColor" height="2.4" rx="0.7" width="2.4" x="4" y={row.y - 1.2} />
                    <path
                        d={`M8.6 ${row.y}H${8.6 + row.width}`}
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeWidth="1.9"
                    />
                </g>
            ))}
        </>
    );
}

/** 6. Read: a document under a scanning line. */
export function ReadGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d={DOCUMENT}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.85"
                    strokeWidth="1.8"
                />
                <path
                    d={DOCUMENT_FOLD}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.65"
                    strokeWidth="1.6"
                />
                <path
                    d="M8.5 11.2H15.2M8.5 14.3H15.2M8.5 17.4H12.6"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.72"
                    strokeWidth="1.65"
                />
            </>
        );
    }

    return (
        <>
            <path d={DOCUMENT} stroke="currentColor" strokeLinejoin="round" strokeOpacity="0.28" strokeWidth="1.8" />
            <path
                d={DOCUMENT_FOLD}
                stroke="currentColor"
                strokeLinejoin="round"
                strokeOpacity="0.28"
                strokeWidth="1.6"
            />
            <path
                d="M8.5 11.2H15.2M8.5 14.3H15.2M8.5 17.4H12.6"
                stroke="currentColor"
                strokeLinecap="round"
                strokeOpacity="0.32"
                strokeWidth="1.6"
            />
            <line
                className={styles.readScan}
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
                x1="4.2"
                x2="19.8"
                y1="8.2"
                y2="8.2"
            />
        </>
    );
}

/** 7. Write: document lines written in sequence. */
export function WriteGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d={DOCUMENT}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.85"
                    strokeWidth="1.8"
                />
                <path
                    d={DOCUMENT_FOLD}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.65"
                    strokeWidth="1.6"
                />
                <path
                    d="M8.4 11.2H15.4M8.4 14.3H15.4M8.4 17.4H13.2"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeWidth="1.85"
                />
            </>
        );
    }

    return (
        <>
            <path d={DOCUMENT} stroke="currentColor" strokeLinejoin="round" strokeOpacity="0.28" strokeWidth="1.8" />
            <path
                d={DOCUMENT_FOLD}
                stroke="currentColor"
                strokeLinejoin="round"
                strokeOpacity="0.28"
                strokeWidth="1.6"
            />
            <path
                className={styles.writeLine}
                d="M8.4 11.2H15.4"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.85"
            />
            <path
                className={styles.writeLineMiddle}
                d="M8.4 14.3H15.4"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.85"
            />
            <path
                className={styles.writeLineLast}
                d="M8.4 17.4H13.2"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.85"
            />
        </>
    );
}
