import type { ComponentType } from "react";

import { cn } from "@/shared/utils";

import {
    AssistantGlyph,
    BashGlyph,
    CodemodeGlyph,
    ConnectGlyph,
    EditGlyph,
    FindGlyph,
    type GlyphProps,
    GrepGlyph,
    GroupGlyph,
    LsGlyph,
    McpGlyph,
    ReadGlyph,
    RefreshGlyph,
    ThinkingGlyph,
    ToolGlyph,
    WorkingGlyph,
    WriteGlyph,
} from "./glyphs";
import styles from "./LoadingIndicator.module.css";

/** The sixteen agent activity glyphs. */
export type LoadingIndicatorKind =
    | "assistant"
    | "bash"
    | "codemode"
    | "connect"
    | "edit"
    | "find"
    | "grep"
    | "group"
    | "ls"
    | "mcp"
    | "read"
    | "refresh"
    | "thinking"
    | "tool"
    | "working"
    | "write";

export type LoadingIndicatorProps = {
    /** Styles the svg root. Layout only: the colors belong to the status. */
    className?: string | undefined;
    /** Glyph semantics. Defaults to "working". */
    kind?: LoadingIndicatorKind | undefined;
    /** Accessible name. Defaults to the glyph name plus the state, such as "Bash running". */
    label?: string | undefined;
    /** Rendered edge in px. Defaults to 20. */
    size?: number | undefined;
    /** Motion tempo while loading. Defaults to "normal". */
    speed?: LoadingIndicatorSpeed | undefined;
    /** Loading animates, done is static, error is static in the error color. Defaults to "loading". */
    status?: LoadingIndicatorStatus | undefined;
};

export type LoadingIndicatorSpeed = "fast" | "normal" | "slow";

/**
 * Three states, one glyph: loading animates, done stands still, and error stands
 * still in the error color.
 */
export type LoadingIndicatorStatus = "done" | "error" | "loading";

const GLYPHS: Record<LoadingIndicatorKind, ComponentType<GlyphProps>> = {
    assistant: AssistantGlyph,
    bash: BashGlyph,
    codemode: CodemodeGlyph,
    connect: ConnectGlyph,
    edit: EditGlyph,
    find: FindGlyph,
    grep: GrepGlyph,
    group: GroupGlyph,
    ls: LsGlyph,
    mcp: McpGlyph,
    read: ReadGlyph,
    refresh: RefreshGlyph,
    thinking: ThinkingGlyph,
    tool: ToolGlyph,
    working: WorkingGlyph,
    write: WriteGlyph,
};

const KIND_LABELS: Record<LoadingIndicatorKind, string> = {
    assistant: "Assistant",
    bash: "Bash",
    codemode: "Code mode",
    connect: "Connection",
    edit: "Edit",
    find: "Find files",
    grep: "Grep",
    group: "Step group",
    ls: "List directory",
    mcp: "MCP",
    read: "Read",
    refresh: "Refresh",
    thinking: "Thinking",
    tool: "Tool call",
    working: "Working",
    write: "Write",
};

const STATUS_LABELS: Record<LoadingIndicatorStatus, string> = {
    done: "completed",
    error: "failed",
    loading: "running",
};

/**
 * The activity indicator for one agent step, a tool call, or a connection.
 *
 * `role="status"` while loading announces the name once; a static state stays an
 * image so a long list of finished steps does not chatter.
 */
export function LoadingIndicator({
    className,
    kind = "working",
    label,
    size = 20,
    speed = "normal",
    status = "loading",
}: LoadingIndicatorProps) {
    const Glyph = GLYPHS[kind];

    return (
        <svg
            aria-label={label ?? `${KIND_LABELS[kind]} ${STATUS_LABELS[status]}`}
            className={cn(styles.root, className)}
            data-kind={kind}
            data-speed={speed}
            data-status={status}
            fill="none"
            height={size}
            role={status === "loading" ? "status" : "img"}
            viewBox="0 0 24 24"
            width={size}
        >
            <Glyph status={status} />
        </svg>
    );
}
