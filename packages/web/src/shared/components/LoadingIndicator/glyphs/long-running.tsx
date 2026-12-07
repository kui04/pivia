import type { GlyphProps } from "./types";

import styles from "../LoadingIndicator.module.css";

const MOBIUS_LOOP =
    "M3.6 12C3.6 17.3 9.6 17.5 12 12C14.4 6.5 20.4 6.7 20.4 12C20.4 17.3 14.4 17.5 12 12C9.6 6.5 3.6 6.7 3.6 12Z";

const THINKING_ORBIT = "M3.5 12A8.5 4.2 0 1 0 20.5 12A8.5 4.2 0 1 0 3.5 12Z";

const CODE_LEFT = "M8.5 7L3.8 12L8.5 17";
const CODE_SLASH = "M13.6 5.8L10.4 18.2";
const CODE_RIGHT = "M15.5 7L20.2 12L15.5 17";

const BASH_FRAME =
    "M6.2 4.2H17.8A3.2 3.2 0 0 1 21 7.4V16.6A3.2 3.2 0 0 1 17.8 19.8H6.2A3.2 3.2 0 0 1 3 16.6V7.4A3.2 3.2 0 0 1 6.2 4.2Z";
const BASH_PROMPT = "M7.6 9.3L10.7 12L7.6 14.7";
const BASH_CURSOR = "M12.4 14.7H16.4";

const COG =
    "M18.03 10.78L20.40 11.04L20.40 12.96L18.03 13.22L17.13 15.40L18.62 17.26L17.26 18.62L15.40 17.13L13.22 18.03L12.96 20.40L11.04 20.40L10.78 18.03L8.60 17.13L6.74 18.62L5.38 17.26L6.87 15.40L5.97 13.22L3.60 12.96L3.60 11.04L5.97 10.78L6.87 8.60L5.38 6.74L6.74 5.38L8.60 6.87L10.78 5.97L11.04 3.60L12.96 3.60L13.22 5.97L15.40 6.87L17.26 5.38L18.62 6.74L17.13 8.60Z";

/** 4. Bash: a terminal frame with a blinking prompt and cursor. */
export function BashGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d={BASH_FRAME}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.82"
                    strokeWidth="1.8"
                />
                <path
                    d={BASH_PROMPT}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.95"
                />
                <path d={BASH_CURSOR} stroke="currentColor" strokeLinecap="round" strokeWidth="1.95" />
            </>
        );
    }

    return (
        <>
            <path d={BASH_FRAME} stroke="currentColor" strokeLinejoin="round" strokeOpacity="0.22" strokeWidth="1.8" />
            <path
                className={styles.bashFrame}
                d={BASH_FRAME}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="18 82"
                strokeLinecap="round"
                strokeOpacity="0.72"
                strokeWidth="1.9"
            />
            <path
                className={styles.bashPrompt}
                d={BASH_PROMPT}
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
            />
            <path
                className={styles.bashCursor}
                d={BASH_CURSOR}
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
            />
        </>
    );
}

/** 3. Code mode: a sweeping bracket pair around a slash. */
export function CodemodeGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d={CODE_LEFT}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.9"
                />
                <path
                    d={CODE_SLASH}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.72"
                    strokeWidth="1.9"
                />
                <path
                    d={CODE_RIGHT}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.9"
                />
            </>
        );
    }

    return (
        <>
            <g className={styles.codemodeLeft}>
                <path
                    d={CODE_LEFT}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeOpacity="0.22"
                    strokeWidth="1.9"
                />
                <path
                    className={styles.codemodeSweep}
                    d={CODE_LEFT}
                    pathLength={100}
                    stroke="currentColor"
                    strokeDasharray="48 120"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                />
            </g>
            <path d={CODE_SLASH} stroke="currentColor" strokeLinecap="round" strokeOpacity="0.22" strokeWidth="1.9" />
            <path
                className={styles.codemodeSweepSlash}
                d={CODE_SLASH}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="48 120"
                strokeLinecap="round"
                strokeWidth="2"
            />
            <g className={styles.codemodeRight}>
                <path
                    d={CODE_RIGHT}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeOpacity="0.22"
                    strokeWidth="1.9"
                />
                <path
                    className={styles.codemodeSweepRight}
                    d={CODE_RIGHT}
                    pathLength={100}
                    stroke="currentColor"
                    strokeDasharray="48 120"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                />
            </g>
        </>
    );
}

/** 2. Thinking: two crossed orbits around a pulsing core. */
export function ThinkingGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <g transform="rotate(42 12 12)">
                    <path d={THINKING_ORBIT} stroke="currentColor" strokeWidth="1.8" />
                </g>
                <g transform="rotate(-42 12 12)">
                    <path d={THINKING_ORBIT} stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.8" />
                </g>
                <circle cx="12" cy="12" fill="currentColor" r="2.1" />
            </>
        );
    }

    return (
        <>
            <g transform="rotate(42 12 12)">
                <path d={THINKING_ORBIT} stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.8" />
                <path
                    className={styles.thinkingHalo}
                    d={THINKING_ORBIT}
                    pathLength={100}
                    stroke="currentColor"
                    strokeDasharray="24 76"
                    strokeLinecap="round"
                    strokeOpacity="0.16"
                    strokeWidth="3"
                />
                <path
                    className={styles.thinkingOrbit}
                    d={THINKING_ORBIT}
                    pathLength={100}
                    stroke="currentColor"
                    strokeDasharray="22 78"
                    strokeLinecap="round"
                    strokeWidth="1.9"
                />
            </g>
            <g transform="rotate(-42 12 12)">
                <path d={THINKING_ORBIT} stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.8" />
                <path
                    className={styles.thinkingOrbitReverse}
                    d={THINKING_ORBIT}
                    pathLength={100}
                    stroke="currentColor"
                    strokeDasharray="18 82"
                    strokeLinecap="round"
                    strokeOpacity="0.82"
                    strokeWidth="1.9"
                />
            </g>
            <circle className={styles.thinkingCore} cx="12" cy="12" fill="currentColor" r="2.1" />
        </>
    );
}

/** 5. Tool call: one precision gear for a generic tool. */
export function ToolGlyph({ status }: GlyphProps) {
    const gear = (
        <>
            <path d={COG} stroke="currentColor" strokeLinejoin="round" strokeWidth="1.75" />
            <circle cx="12" cy="12" r="2.75" stroke="currentColor" strokeWidth="1.75" />
        </>
    );

    if (status !== "loading") {
        return gear;
    }

    return <g className={styles.toolSpin}>{gear}</g>;
}

/** 1. Working: a continuous two-to-one Moebius loop. */
export function WorkingGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <path
                d={MOBIUS_LOOP}
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.9"
            />
        );
    }

    return (
        <>
            <path
                d={MOBIUS_LOOP}
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity="0.2"
                strokeWidth="1.9"
            />
            <path
                className={styles.workingHalo}
                d={MOBIUS_LOOP}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="24 76"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity="0.16"
                strokeWidth="3.1"
            />
            <path
                className={styles.workingLoop}
                d={MOBIUS_LOOP}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="22 78"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
            />
            <path
                className={styles.workingTrail}
                d={MOBIUS_LOOP}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="8 92"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity="0.42"
                strokeWidth="1.8"
            />
        </>
    );
}
