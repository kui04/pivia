import type { GlyphProps } from "./types";

import styles from "../LoadingIndicator.module.css";
import { STROKE } from "./stroke";

const BOT_ANTENNA = "M12 8V4H8";
const BOT_ARM_LEFT = "M2 14h2";
const BOT_ARM_RIGHT = "M20 14h2";
const BOT_EYE_LEFT = "M9 13v2";
const BOT_EYE_RIGHT = "M15 13v2";

const DOCUMENT = "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2z";
const DOCUMENT_FOLD = "M14 2v6h6";

const PEN =
    "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z";

const LS_ROWS = [
    { width: 13, y: 5 },
    { width: 9, y: 12 },
    { width: 13, y: 19 },
] as const;

/** Assistant: a bot head whose eyes pulse while the reply generates. */
export function AssistantGlyph({ status }: GlyphProps) {
    const eyeClassName = status === "loading" ? styles.assistantEye : undefined;

    return (
        <>
            <path d={BOT_ANTENNA} {...STROKE} />
            <rect height={12} rx={2} width={16} x={4} y={8} {...STROKE} />
            <path d={BOT_ARM_LEFT} {...STROKE} />
            <path d={BOT_ARM_RIGHT} {...STROKE} />
            <path className={eyeClassName} d={BOT_EYE_LEFT} {...STROKE} />
            <path className={eyeClassName} d={BOT_EYE_RIGHT} {...STROKE} />
        </>
    );
}

/** Edit: a pen rewriting one line. */
export function EditGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <path className={loading ? styles.editLine : undefined} d="M13 21h8" {...STROKE} />
            <g className={loading ? styles.editPen : undefined}>
                <path d={PEN} {...STROKE} />
                <path d="m15 5 4 4" {...STROKE} />
            </g>
        </>
    );
}

/** Find files: a radar sweep with a contact ping. */
export function FindGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <circle cx="12" cy="12" r="9" {...STROKE} />
            <g className={loading ? styles.findSweep : undefined} transform={loading ? undefined : "rotate(45 12 12)"}>
                <path d="M12 12V5" {...STROKE} />
            </g>
            {loading ? <path className={styles.findPing} d="M8 16h.01" {...STROKE} /> : null}
        </>
    );
}

/** Grep: text lines with a lens scanning one match. */
export function GrepGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <path d="M21 5H3M10 19H3" {...STROKE} />
            <path className={loading ? styles.grepHit : undefined} d="M10 12H3" {...STROKE} />
            <g className={loading ? styles.grepLens : undefined}>
                <circle cx="17" cy="15" r="3" {...STROKE} />
                <path d="m21 19-1.9-1.9" {...STROKE} />
            </g>
        </>
    );
}

/** List directory: directory rows appearing one after another. */
export function LsGlyph({ status }: GlyphProps) {
    const rowClasses = [styles.lsRow, styles.lsRowMiddle, styles.lsRowLast] as const;

    return (
        <>
            {LS_ROWS.map((row, index) => (
                <g className={status === "loading" ? rowClasses[index] : undefined} key={row.y}>
                    <path d={`M3 ${row.y}h.01`} {...STROKE} />
                    <path d={`M8 ${row.y}h${row.width}`} {...STROKE} />
                </g>
            ))}
        </>
    );
}

/** Read: a line scanning down a document. */
export function ReadGlyph({ status }: GlyphProps) {
    return (
        <>
            <path d={DOCUMENT} {...STROKE} />
            <path d={DOCUMENT_FOLD} {...STROKE} />
            {status === "loading" ? (
                <path className={styles.readScan} d="M8 12H16" {...STROKE} />
            ) : (
                <path d="M8 13H16M8 17H13" {...STROKE} />
            )}
        </>
    );
}

/** Write: document lines written in sequence. */
export function WriteGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <path d={DOCUMENT} {...STROKE} />
            <path d={DOCUMENT_FOLD} {...STROKE} />
            <path className={loading ? styles.writeLine : undefined} d="M8 13H16" {...STROKE} />
            <path className={loading ? styles.writeLineMiddle : undefined} d="M8 17H12" {...STROKE} />
            <path className={loading ? styles.writeCursor : undefined} d="M16 17h.01" {...STROKE} />
        </>
    );
}
