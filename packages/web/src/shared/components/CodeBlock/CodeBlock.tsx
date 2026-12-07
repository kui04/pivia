import type { ReactElement } from "react";

import { Check, Copy, WrapText, X } from "lucide-react";
import { memo, startTransition, useEffect, useMemo, useState } from "react";

import { Clipboard, cn } from "@/shared/utils";

import { IconButton } from "../IconButton";
import { ScrollArea } from "../ScrollArea";
import { Tabular } from "../Tabular";
import { VisuallyHidden } from "../VisuallyHidden";
import styles from "./CodeBlock.module.css";
import { type DiffLine, parseDiffLines } from "./diff";
import { type Grammar, highlight, type HighlightTokenLines, resolveLanguage } from "./highlight";

export type CodeBlockProps = {
    className?: string | undefined;
    /** Text that is rendered and copied. */
    code: string;
    /** Hide the copy button. */
    copyable?: boolean;
    /** Wrap lines on first render; the toolbar toggle owns the state afterwards. */
    defaultWrap?: boolean;
    /** Header label such as "ts"; it also chooses the grammar. */
    language?: string | undefined;
    /** Show a line-number gutter in front of every line. */
    lineNumbers?: boolean;
    /** Optional class name passed to the inner ScrollArea root (for vertical sizing). */
    scrollClassName?: string | undefined;
    /** Number of the first line. Only used together with `lineNumbers`. */
    startLine?: number;
    /**
     * True while the source keeps changing. The block stays plain and skips the
     * grammar work until the answer is complete, then highlights once.
     */
    streaming?: boolean;
    /** Optional class name passed to the inner ScrollArea viewport. */
    viewportClassName?: string | undefined;
};

type CopyState = {
    readonly pulse: number;
    readonly status: CopyStatus;
};

type CopyStatus = "copied" | "failed" | "idle";

/** A highlight result together with the source that produced it. */
type Highlighted = {
    readonly lines: HighlightTokenLines;
    readonly source: HighlightSource;
};

/** The exact input a highlight result belongs to. */
type HighlightSource = {
    readonly code: string;
    readonly grammar: Grammar;
};

/** How the `language` prop renders: plain text, a parsed diff, or Shiki tokens. */
type LanguageMode =
    { readonly grammar: Grammar; readonly kind: "highlight" } | { readonly kind: "diff" } | { readonly kind: "plain" };

/** How long the copy control keeps its success or failure state. */
const COPY_FEEDBACK_MS = 2000;

function CodeBlockInner({
    className,
    code,
    copyable = true,
    defaultWrap = false,
    language,
    lineNumbers = false,
    scrollClassName,
    startLine = 1,
    streaming = false,
    viewportClassName,
}: CodeBlockProps): ReactElement {
    const mode = useMemo(() => resolveLanguageMode(language), [language]);
    const grammar = mode.kind === "highlight" ? mode.grammar : undefined;
    const source = useMemo(() => (grammar === undefined ? undefined : { code, grammar }), [code, grammar]);
    const [highlighted, setHighlighted] = useState<Highlighted>();

    useEffect(() => {
        if (source === undefined || streaming) {
            return;
        }

        const controller = new AbortController();
        highlight(source.code, source.grammar.id, { signal: controller.signal }).then(
            (lines) => {
                if (!controller.signal.aborted && lines !== undefined) {
                    // The worker owns the expensive tokenization. Committing the tokens is
                    // low priority so a streaming message keeps the frame budget; the
                    // highlight settles when React has time, or when the stream ends.
                    startTransition(() => {
                        setHighlighted({ lines, source });
                    });
                }
            },
            () => undefined,
        );

        return () => {
            controller.abort();
        };
    }, [source, streaming]);

    const [wrapped, setWrapped] = useState(defaultWrap);
    const [copyState, setCopyState] = useState<CopyState>({ pulse: 0, status: "idle" });

    useEffect(() => {
        if (copyState.status === "idle") {
            return;
        }

        const timer = window.setTimeout(() => {
            setCopyState((current) => ({ pulse: current.pulse, status: "idle" }));
        }, COPY_FEEDBACK_MS);
        return () => {
            window.clearTimeout(timer);
        };
    }, [copyState.pulse, copyState.status]);

    const copy = (text: string): void => {
        if (text.length === 0) {
            return;
        }

        Clipboard.copy(text).then(
            () => {
                setCopyState((current) => ({ pulse: current.pulse + 1, status: "copied" }));
            },
            () => {
                setCopyState((current) => ({ pulse: current.pulse + 1, status: "failed" }));
            },
        );
    };

    const sourceLines = useMemo(() => code.split("\n"), [code]);
    const diffLines = useMemo(
        () => (mode.kind === "diff" ? parseDiffLines(sourceLines) : undefined),
        [mode, sourceLines],
    );
    // The diff grammar only paints the signs, so a diff renders its lines directly;
    // every other language gets Shiki tokens.
    const displayLines = useMemo<readonly DiffLine[]>(
        () => diffLines ?? sourceLines.map((content): DiffLine => ({ content, kind: "context" })),
        [diffLines, sourceLines],
    );
    const lineLabels = useMemo(
        () => (lineNumbers ? sourceLines.map((_, index) => `${startLine + index}`) : []),
        [lineNumbers, sourceLines, startLine],
    );
    // Tabular digits share one advance, so a right-aligned gutter of N ch fits any
    // label of N characters even though the number uses the proportional UI font.
    const gutterChars = lineLabels.reduce((max, label) => Math.max(max, label.length), 0);
    const hasGutter = lineNumbers || mode.kind === "diff";
    const isDiff = mode.kind === "diff";
    const tokens = streaming ? undefined : currentTokens(highlighted, source);
    const hasLanguage = language !== undefined && language.trim() !== "";
    const codeLabel = hasLanguage ? `${language} code` : "Code";

    const toolbar = (
        <>
            <IconButton
                aria-pressed={wrapped}
                label="Wrap lines"
                onClick={() => {
                    setWrapped(!wrapped);
                }}
            >
                <WrapText />
            </IconButton>
            {copyable ? (
                <IconButton
                    className={styles.copyButton}
                    label="Copy code"
                    onClick={() => {
                        copy(code);
                    }}
                >
                    {copyState.status === "copied" ? <Check /> : copyState.status === "failed" ? <X /> : <Copy />}
                </IconButton>
            ) : null}
        </>
    );

    return (
        <div className={cn(styles.block, className)} data-slot="code-block">
            {hasLanguage ? (
                <div className={styles.header}>
                    <span className={styles.language} data-slot="code-block-language">
                        {language}
                    </span>
                    <div className={styles.toolbar} data-slot="code-block-toolbar">
                        {toolbar}
                    </div>
                </div>
            ) : null}
            <ScrollArea className={scrollClassName} label={codeLabel} viewportClassName={viewportClassName}>
                <pre
                    className={cn(styles.pre, wrapped && styles.wrapped)}
                    data-gutter={hasGutter || undefined}
                    data-numbered={lineNumbers || undefined}
                    data-wrap={wrapped || undefined}
                >
                    <code className={styles.code}>
                        {displayLines.map((line, index) => (
                            <span
                                className={styles.line}
                                data-slot="code-block-line"
                                data-variant={lineVariant(line)}
                                key={index}
                            >
                                {hasGutter ? (
                                    <span className={styles.gutter} data-slot="code-block-gutter">
                                        {lineNumbers ? (
                                            <Tabular
                                                aria-hidden="true"
                                                className={styles.lineNumber}
                                                data-slot="code-block-line-number"
                                                style={{ minWidth: `${gutterChars}ch` }}
                                            >
                                                {lineLabels[index]}
                                            </Tabular>
                                        ) : null}
                                        {isDiff ? (
                                            <span className={styles.marker} data-slot="code-block-marker">
                                                {lineMarker(line)}
                                            </span>
                                        ) : null}
                                    </span>
                                ) : null}
                                <span className={styles.lineContent} data-slot="code-block-line-content">
                                    {isDiff || tokens === undefined
                                        ? line.content
                                        : tokens[index]?.map((token) => (
                                              <span key={token.offset} style={token.htmlStyle}>
                                                  {token.content}
                                              </span>
                                          ))}
                                </span>
                            </span>
                        ))}
                    </code>
                </pre>
            </ScrollArea>
            {hasLanguage ? null : (
                <div className={styles.floatingToolbar} data-slot="code-block-floating-toolbar">
                    {toolbar}
                </div>
            )}
            <VisuallyHidden role="status">{copyFeedbackText(copyState.status)}</VisuallyHidden>
        </div>
    );
}

function copyFeedbackText(status: CopyStatus): string {
    switch (status) {
        case "copied":
            return "Copied";
        case "failed":
            return "Copy failed";
        case "idle":
            return "";
    }
}

/** Keeps a result only while its source is still the source on screen. */
function currentTokens(
    highlighted: Highlighted | undefined,
    source: HighlightSource | undefined,
): HighlightTokenLines | undefined {
    return highlighted !== undefined && highlighted.source === source ? highlighted.lines : undefined;
}

function lineMarker(line: DiffLine): "-" | "" | "+" {
    switch (line.kind) {
        case "added":
            return "+";
        case "context":
        case "meta":
            return "";
        case "removed":
            return "-";
    }
}

function lineVariant(line: DiffLine): "added" | "default" | "removed" {
    switch (line.kind) {
        case "added":
            return "added";
        case "context":
        case "meta":
            return "default";
        case "removed":
            return "removed";
    }
}

function resolveLanguageMode(language: string | undefined): LanguageMode {
    if (language === undefined || language.trim() === "") {
        return { kind: "plain" };
    }
    const grammar = resolveLanguage(language.trim());
    if (grammar === undefined) {
        return { kind: "plain" };
    }
    return grammar.id === "diff" ? { kind: "diff" } : { grammar, kind: "highlight" };
}

/** Displays syntax-highlighted code with optional line numbers, diff gutter, and copy button. */
export const CodeBlock = memo(CodeBlockInner);
