import type { GlyphProps } from "./types";

import styles from "../LoadingIndicator.module.css";
import { STROKE, TRACK_OPACITY } from "./stroke";

const MCP_TOP = "M4 2H20A2 2 0 0 1 22 4V8A2 2 0 0 1 20 10H4A2 2 0 0 1 2 8V4A2 2 0 0 1 4 2Z";
const MCP_BOTTOM = "M4 14H20A2 2 0 0 1 22 16V20A2 2 0 0 1 20 22H4A2 2 0 0 1 2 20V16A2 2 0 0 1 4 14Z";

const GROUP_TOP =
    "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z";
const GROUP_MIDDLE = "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12";
const GROUP_BOTTOM = "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17";

const LEFT_LINK = "M10 19H8a5 7 0 0 1 0-14h2";
const RIGHT_LINK = "M14 5h2a5 7 0 0 1 0 14h-2";

/** Connection: separated links when failed, joined links when established. */
export function ConnectGlyph({ status }: GlyphProps) {
    if (status === "error") {
        return (
            <>
                <path d={LEFT_LINK} transform="translate(-1 0)" {...STROKE} />
                <path d={RIGHT_LINK} transform="translate(1 0)" {...STROKE} />
            </>
        );
    }

    const loading = status === "loading";

    return (
        <>
            <g className={loading ? styles.connectLeft : undefined}>
                <path d={LEFT_LINK} {...STROKE} />
            </g>
            <g className={loading ? styles.connectRight : undefined}>
                <path d={RIGHT_LINK} {...STROKE} />
            </g>
            <path className={loading ? styles.connectBridge : undefined} d="M9 12h6" {...STROKE} />
        </>
    );
}

/** Step group: stacked layers rippling while the group runs. */
export function GroupGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <path className={loading ? styles.groupWave : undefined} d={GROUP_TOP} {...STROKE} />
            <path className={loading ? styles.groupWaveMiddle : undefined} d={GROUP_MIDDLE} {...STROKE} />
            <path className={loading ? styles.groupWaveLast : undefined} d={GROUP_BOTTOM} {...STROKE} />
        </>
    );
}

/** MCP: stacked server blades exchanging a request and a response. */
export function McpGlyph({ status }: GlyphProps) {
    const loading = status === "loading";

    return (
        <>
            <path d={MCP_TOP} {...STROKE} strokeOpacity={loading ? TRACK_OPACITY : undefined} />
            <path d={MCP_BOTTOM} {...STROKE} strokeOpacity={loading ? TRACK_OPACITY : undefined} />
            {loading ? (
                <>
                    <path
                        className={styles.mcpRequest}
                        d={MCP_TOP}
                        pathLength={100}
                        strokeDasharray="24 76"
                        {...STROKE}
                    />
                    <path
                        className={styles.mcpResponse}
                        d={MCP_BOTTOM}
                        pathLength={100}
                        strokeDasharray="24 76"
                        {...STROKE}
                    />
                </>
            ) : null}
            <path className={loading ? styles.mcpLed : undefined} d="M6 6h.01" {...STROKE} />
            <path className={loading ? styles.mcpLedSecond : undefined} d="M6 18h.01" {...STROKE} />
        </>
    );
}

/** Refresh: two arrows chasing each other around a circle. */
export function RefreshGlyph({ status }: GlyphProps) {
    return (
        <g className={status === "loading" ? styles.refreshSpin : undefined}>
            <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" {...STROKE} />
            <path d="M21 3v5h-5" {...STROKE} />
            <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" {...STROKE} />
            <path d="M8 16H3v5" {...STROKE} />
        </g>
    );
}
