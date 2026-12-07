import type { GlyphProps } from "./types";

import styles from "../LoadingIndicator.module.css";
import { STROKE, TRACK_OPACITY } from "./stroke";

const INFINITY_LOOP = "M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8";

const ATOM_ORBIT =
    "M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z";
const ATOM_ORBIT_CROSS =
    "M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z";

const CODE_LEFT = "m6 8-4 4 4 4";
const CODE_SLASH = "m14.5 4-5 16";
const CODE_RIGHT = "m18 16 4-4-4-4";

const BASH_FRAME = "M5 3H19A2 2 0 0 1 21 5V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3Z";
const BASH_PROMPT = "m7 11 2-2-2-2";
const BASH_CURSOR = "M11 13h4";

const COG =
    "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915";

/** Bash: a terminal frame with a blinking prompt and cursor. */
export function BashGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <path d={BASH_FRAME} {...STROKE} strokeOpacity={loading ? TRACK_OPACITY : undefined} />
            {loading ? (
                <path
                    className={styles.bashFrame}
                    d={BASH_FRAME}
                    pathLength={100}
                    strokeDasharray="18 82"
                    {...STROKE}
                />
            ) : null}
            <path className={loading ? styles.bashPrompt : undefined} d={BASH_PROMPT} {...STROKE} />
            <path className={loading ? styles.bashCursor : undefined} d={BASH_CURSOR} {...STROKE} />
        </>
    );
}

/** Code mode: a sweeping bracket pair around a slash. */
export function CodemodeGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path d={CODE_LEFT} {...STROKE} />
                <path d={CODE_SLASH} {...STROKE} />
                <path d={CODE_RIGHT} {...STROKE} />
            </>
        );
    }

    return (
        <>
            <g className={styles.codemodeLeft}>
                <path d={CODE_LEFT} {...STROKE} strokeOpacity={TRACK_OPACITY} />
                <path
                    className={styles.codemodeSweep}
                    d={CODE_LEFT}
                    pathLength={100}
                    strokeDasharray="48 120"
                    {...STROKE}
                />
            </g>
            <path d={CODE_SLASH} {...STROKE} strokeOpacity={TRACK_OPACITY} />
            <path
                className={styles.codemodeSweepSlash}
                d={CODE_SLASH}
                pathLength={100}
                strokeDasharray="48 120"
                {...STROKE}
            />
            <g className={styles.codemodeRight}>
                <path d={CODE_RIGHT} {...STROKE} strokeOpacity={TRACK_OPACITY} />
                <path
                    className={styles.codemodeSweepRight}
                    d={CODE_RIGHT}
                    pathLength={100}
                    strokeDasharray="48 120"
                    {...STROKE}
                />
            </g>
        </>
    );
}

/** Thinking: two crossed orbits around a pulsing core. */
export function ThinkingGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path d={ATOM_ORBIT} {...STROKE} />
                <path d={ATOM_ORBIT_CROSS} {...STROKE} />
                <circle cx="12" cy="12" r="1" {...STROKE} />
            </>
        );
    }

    return (
        <>
            <path d={ATOM_ORBIT} {...STROKE} strokeOpacity={TRACK_OPACITY} />
            <path
                className={styles.thinkingOrbit}
                d={ATOM_ORBIT}
                pathLength={100}
                strokeDasharray="22 78"
                {...STROKE}
            />
            <path d={ATOM_ORBIT_CROSS} {...STROKE} strokeOpacity={TRACK_OPACITY} />
            <path
                className={styles.thinkingOrbitReverse}
                d={ATOM_ORBIT_CROSS}
                pathLength={100}
                strokeDasharray="22 78"
                {...STROKE}
            />
            <circle className={styles.thinkingCore} cx="12" cy="12" r="1" {...STROKE} />
        </>
    );
}

/** Tool call: one gear for a generic tool. */
export function ToolGlyph({ status }: GlyphProps) {
    const gear = (
        <>
            <path d={COG} {...STROKE} />
            <circle cx="12" cy="12" r="3" {...STROKE} />
        </>
    );

    if (status !== "loading") {
        return gear;
    }

    return <g className={styles.toolSpin}>{gear}</g>;
}

/** Working: a continuous infinity loop. */
export function WorkingGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return <path d={INFINITY_LOOP} {...STROKE} />;
    }

    return (
        <>
            <path d={INFINITY_LOOP} {...STROKE} strokeOpacity={TRACK_OPACITY} />
            <path
                className={styles.workingLoop}
                d={INFINITY_LOOP}
                pathLength={100}
                strokeDasharray="30 70"
                {...STROKE}
            />
        </>
    );
}
