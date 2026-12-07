import type { GlyphProps } from "./types";

import styles from "../LoadingIndicator.module.css";

const REFRESH_TRACK =
    "M7.8 6.4H16.2A4.6 4.6 0 0 1 20.8 11V13A4.6 4.6 0 0 1 16.2 17.6H7.8A4.6 4.6 0 0 1 3.2 13V11A4.6 4.6 0 0 1 7.8 6.4Z";

const MCP_TOP = "M5.5 4.2H18.5A2 2 0 0 1 20.5 6.2V8.4A2 2 0 0 1 18.5 10.4H5.5A2 2 0 0 1 3.5 8.4V6.2A2 2 0 0 1 5.5 4.2Z";
const MCP_BOTTOM =
    "M5.5 13.6H18.5A2 2 0 0 1 20.5 15.6V17.8A2 2 0 0 1 18.5 19.8H5.5A2 2 0 0 1 3.5 17.8V15.6A2 2 0 0 1 5.5 13.6Z";

const GROUP_TOP = "M12 4.2L20 8.3L12 12.4L4 8.3Z";
const GROUP_MIDDLE = "M4.4 12.5L12 16.4L19.6 12.5";
const GROUP_BOTTOM = "M4.4 16.3L12 20.2L19.6 16.3";

/** 13. Connection: separated links when failed, joined links when established. */
export function ConnectGlyph({ status }: GlyphProps) {
    const leftLink = "M9.8 8.5H6.9A3.5 3.5 0 0 0 6.9 15.5H9.8";
    const rightLink = "M14.2 8.5H17.1A3.5 3.5 0 0 1 17.1 15.5H14.2";

    if (status === "error") {
        return (
            <>
                <g transform="translate(-1.3, 0)">
                    <path d={leftLink} stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
                </g>
                <g transform="translate(1.3, 0)">
                    <path d={rightLink} stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
                </g>
                <path
                    d="M10.9 14.2L13.1 9.8"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.65"
                    strokeWidth="1.7"
                />
            </>
        );
    }

    if (status !== "loading") {
        return (
            <>
                <path d={leftLink} stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
                <path d={rightLink} stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
                <path d="M8.6 12H15.4" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
            </>
        );
    }

    return (
        <>
            <g className={styles.connectLeft}>
                <path d={leftLink} stroke="currentColor" strokeLinecap="round" strokeOpacity="0.85" strokeWidth="1.9" />
            </g>
            <g className={styles.connectRight}>
                <path
                    d={rightLink}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.85"
                    strokeWidth="1.9"
                />
            </g>
            <circle className={styles.connectDot} cx="9.5" cy="12" fill="currentColor" r="1.25" />
            <circle className={styles.connectDotSecond} cx="14.5" cy="12" fill="currentColor" r="1.25" />
        </>
    );
}

/** 15. Step group: stacked layers rippling while the group runs. */
export function GroupGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path d={GROUP_TOP} stroke="currentColor" strokeLinejoin="round" strokeWidth="1.8" />
                <path
                    d={GROUP_MIDDLE}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeOpacity="0.82"
                    strokeWidth="1.8"
                />
                <path
                    d={GROUP_BOTTOM}
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeOpacity="0.62"
                    strokeWidth="1.8"
                />
            </>
        );
    }

    return (
        <>
            <path
                className={styles.groupWave}
                d={GROUP_TOP}
                stroke="currentColor"
                strokeLinejoin="round"
                strokeWidth="1.85"
            />
            <path
                className={styles.groupWaveMiddle}
                d={GROUP_MIDDLE}
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.85"
            />
            <path
                className={styles.groupWaveLast}
                d={GROUP_BOTTOM}
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.85"
            />
        </>
    );
}

/** 14. MCP: stacked server blades exchanging a request and a response. */
export function McpGlyph({ status }: GlyphProps) {
    if (status !== "loading") {
        return (
            <>
                <path
                    d={MCP_TOP}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.85"
                    strokeWidth="1.75"
                />
                <path
                    d={MCP_BOTTOM}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.85"
                    strokeWidth="1.75"
                />
                <circle cx="7.2" cy="7.3" fill="currentColor" r="1.15" />
                <circle cx="7.2" cy="16.7" fill="currentColor" r="1.15" />
                <path
                    d="M11 7.3H16.8M11 16.7H16.8"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeOpacity="0.72"
                    strokeWidth="1.75"
                />
            </>
        );
    }

    return (
        <>
            <path d={MCP_TOP} stroke="currentColor" strokeLinejoin="round" strokeOpacity="0.28" strokeWidth="1.75" />
            <path d={MCP_BOTTOM} stroke="currentColor" strokeLinejoin="round" strokeOpacity="0.28" strokeWidth="1.75" />
            <path
                className={styles.mcpRequest}
                d={MCP_TOP}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="24 76"
                strokeLinecap="round"
                strokeWidth="1.85"
            />
            <path
                className={styles.mcpResponse}
                d={MCP_BOTTOM}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="24 76"
                strokeLinecap="round"
                strokeOpacity="0.85"
                strokeWidth="1.85"
            />
            <circle className={styles.mcpLed} cx="7.2" cy="7.3" fill="currentColor" r="1.2" />
            <circle className={styles.mcpLedSecond} cx="7.2" cy="16.7" fill="currentColor" r="1.2" />
            <path
                d="M11 7.3H16.8M11 16.7H16.8"
                stroke="currentColor"
                strokeLinecap="round"
                strokeOpacity="0.55"
                strokeWidth="1.75"
            />
        </>
    );
}

/** 12. Refresh: two light beams running around a track. */
export function RefreshGlyph({ status }: GlyphProps) {
    const chevrons = (
        <>
            <path
                d="M12.4 4.3L14.6 6.4L12.4 8.5"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.85"
            />
            <path
                d="M11.6 15.5L9.4 17.6L11.6 19.7"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.85"
            />
        </>
    );

    if (status !== "loading") {
        return (
            <>
                <path
                    d={REFRESH_TRACK}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeOpacity="0.82"
                    strokeWidth="1.85"
                />
                {chevrons}
            </>
        );
    }

    return (
        <>
            <path
                d={REFRESH_TRACK}
                stroke="currentColor"
                strokeLinejoin="round"
                strokeOpacity="0.22"
                strokeWidth="1.85"
            />
            <path
                className={styles.refreshHalo}
                d={REFRESH_TRACK}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="24 76"
                strokeLinecap="round"
                strokeOpacity="0.16"
                strokeWidth="3.1"
            />
            <path
                className={styles.refreshBeam}
                d={REFRESH_TRACK}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="22 78"
                strokeLinecap="round"
                strokeWidth="1.95"
            />
            <path
                className={styles.refreshTrail}
                d={REFRESH_TRACK}
                pathLength={100}
                stroke="currentColor"
                strokeDasharray="12 88"
                strokeLinecap="round"
                strokeOpacity="0.52"
                strokeWidth="1.8"
            />
            {chevrons}
        </>
    );
}
