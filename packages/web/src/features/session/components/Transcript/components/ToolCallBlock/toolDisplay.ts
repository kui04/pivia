import type { LoadingIndicatorKind } from "@components";

import type { TranscriptToolKind } from "../../../../model";

interface ToolDisplay {
    readonly indicatorKind: LoadingIndicatorKind;
    readonly label?: string | undefined;
}

const TOOL_DISPLAY: Record<TranscriptToolKind, ToolDisplay> = {
    bash: { indicatorKind: "bash", label: "Bash" },
    codemode: { indicatorKind: "codemode", label: "Codemode" },
    edit: { indicatorKind: "edit", label: "Edit" },
    find: { indicatorKind: "find", label: "Find" },
    generic: { indicatorKind: "tool" },
    grep: { indicatorKind: "grep", label: "Grep" },
    ls: { indicatorKind: "ls", label: "Ls" },
    powershell: { indicatorKind: "bash", label: "PowerShell" },
    read: { indicatorKind: "read", label: "Read" },
    tool_search: { indicatorKind: "grep", label: "Tool search" },
    write: { indicatorKind: "write", label: "Write" },
};

const MCP_PREFIX = /^mcp(?:__|_|-|$)/i;

/** Resolve display label and {@link LoadingIndicatorKind} glyph for one built-in or extension tool call. */
export function toolDisplay(
    kind: TranscriptToolKind,
    toolName: string,
): { readonly indicatorKind: LoadingIndicatorKind; readonly label: string } {
    const entry = TOOL_DISPLAY[kind];
    const indicatorKind = kind === "generic" && MCP_PREFIX.test(toolName) ? "mcp" : entry.indicatorKind;
    return { indicatorKind, label: entry.label ?? toolName };
}
