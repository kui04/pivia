import "katex/dist/katex.min.css";

import type { ComponentProps, ReactElement, MouseEvent as ReactMouseEvent } from "react";
import type { Components, ExtraProps, Options } from "react-markdown";

import { createContext, memo, useCallback, useContext, useDeferredValue, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import { cn } from "@/shared/utils";

import { CodeBlock } from "../CodeBlock";
import { Image } from "../Image";
import { ImageViewer } from "../ImageViewer";
import { ScrollArea } from "../ScrollArea";
import { createMarkdownBlockPlanner, markdownRenderSegments } from "./markdown-blocks";
import { flattenText, type MarkdownImage, parseMarkdownFence, parseMarkdownImage } from "./markdown-content";
import { classifyMarkdownLink, focusFragmentTarget } from "./markdown-links";
import { CLOSED_VIEWER, closeViewer, type MarkdownViewer, openViewer, visibleViewerImage } from "./markdown-viewer";
import styles from "./Markdown.module.css";
import { remarkCurrency } from "./remark-currency";

export type MarkdownProps = {
    className?: string | undefined;
    /** Markdown content, exactly as it arrived from the model. */
    content: string;
    /**
     * Called when a link is followed. The renderer never lets the page navigate
     * itself, so a link without this handler is inert.
     */
    onOpenLink?: ((href: string) => void) | undefined;
    /** True while the content is still arriving. */
    streaming?: boolean;
};

type MarkdownContextValue = {
    readonly onOpenLink: ((href: string) => void) | undefined;
    readonly openImage: (image: MarkdownImage) => void;
};

const MarkdownContext = createContext<MarkdownContextValue>({
    onOpenLink: undefined,
    openImage: () => {},
});

/** Whether this document's source can still change, so its code blocks stay plain. */
const MarkdownDocumentContext = createContext(false);

/** The text of the task item, so its checkbox can carry the item's name. */
const TaskTextContext = createContext<string | undefined>(undefined);

/** An image inside a link cannot also be a button; the link keeps the image. */
const ImageLinkContext = createContext(false);

const REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [remarkGfm, remarkMath, remarkCurrency, remarkBreaks];

const REHYPE_PLUGINS: NonNullable<Options["rehypePlugins"]> = [
    [
        rehypeKatex,
        {
            // KaTeX colors a formula it cannot parse instead of failing the message.
            errorColor: "var(--md-error)",
            // Agent output often contains unicode text in formulas; KaTeX warns,
            // but the formula is still worth drawing.
            strict: "ignore",
        },
    ],
];

/**
 * One set of renderers for every instance: React compares component types, so a
 * map rebuilt per render would unmount every block and lose the state of the code
 * blocks while the answer streams in. The renderers read the per-message values
 * from the context instead.
 */
const COMPONENTS: Components = {
    a: MarkdownLink,
    code: InlineCode,
    img: MarkdownImageElement,
    input: TaskCheckbox,
    li: ListItem,
    pre: CodeFence,
    span: MarkdownSpan,
    table: MarkdownTable,
};

/**
 * One markdown document parsed as a whole.
 *
 * The source and the streaming flag are the memo keys. A finished block keeps its
 * source and false flag, so the next token does not re-render it; the tail changes
 * both while it grows, then keeps the final source.
 */
const MarkdownDocument = memo(function MarkdownDocument({
    source,
    streaming,
}: {
    readonly source: string;
    readonly streaming: boolean;
}): ReactElement {
    return (
        <MarkdownDocumentContext.Provider value={streaming}>
            <ReactMarkdown
                components={COMPONENTS}
                rehypePlugins={REHYPE_PLUGINS}
                remarkPlugins={REMARK_PLUGINS}
                // Raw HTML stays out of the message; a model writes markup in a fence.
                skipHtml
            >
                {source}
            </ReactMarkdown>
        </MarkdownDocumentContext.Provider>
    );
});

/**
 * Growing source rendered as parse-exact blocks plus a live tail.
 *
 * Block boundaries come from the same micromark/mdast extensions as the renderer,
 * so a list, a blockquote, a table or an indented code block keeps its place.
 *
 * Reference links and footnotes couple blocks, so such a message renders as one
 * document. That fallback replaces the block tree and remounts the message, which
 * resets focus and code-block state inside it.
 */
const MessageMarkdown = memo(function MessageMarkdown({
    source,
    streaming,
}: {
    readonly source: string;
    readonly streaming: boolean;
}): ReactElement {
    const [planner] = useState(createMarkdownBlockPlanner);
    // `plan` is observationally pure: an unchanged source returns the cached plan, an
    // extension reuses verified blocks, and any other source starts over, so a double
    // render or a discarded concurrent render cannot produce a wrong plan.
    const segments = markdownRenderSegments(planner.plan(source));

    return (
        <>
            {segments.map((segment, index) => (
                // The source only grows, so a promoted tail keeps its segment index
                // without remounting. Only the tail stays plain while the message streams;
                // a closed block highlights as soon as it closes.
                <MarkdownDocument
                    key={index}
                    source={segment.source}
                    streaming={streaming && segment.kind === "tail"}
                />
            ))}
        </>
    );
});

function MarkdownInner({ className, content, onOpenLink, streaming = false }: MarkdownProps): ReactElement {
    // While tokens arrive faster than frames, let React drop intermediate sources:
    // the reader waits for one frame, not for every parse on the way to it.
    const deferred = useDeferredValue(content);
    const source = streaming ? deferred : content;
    const [viewer, setViewer] = useState<MarkdownViewer>(CLOSED_VIEWER);
    // A message that streamed once keeps its block tree after the stream ends, so the
    // finished answer is not remounted into a single document.
    const [streamed, setStreamed] = useState(streaming);
    if (streaming && !streamed) {
        setStreamed(true);
    }
    const openImage = useCallback((image: MarkdownImage) => {
        setViewer(openViewer(image));
    }, []);
    const context = useMemo(() => ({ onOpenLink, openImage }), [onOpenLink, openImage]);
    const visible = visibleViewerImage(viewer);

    return (
        <MarkdownContext.Provider value={context}>
            <div className={cn(styles.root, className)} data-slot="markdown" data-streaming={streaming || undefined}>
                {streaming || streamed ? (
                    <MessageMarkdown source={source} streaming={streaming} />
                ) : (
                    <MarkdownDocument source={source} streaming={false} />
                )}
            </div>
            <ImageViewer
                alt={visible?.alt ?? ""}
                caption={visible?.title}
                onOpenChange={(open) => {
                    if (!open) {
                        setViewer((current) => closeViewer(current));
                    }
                }}
                open={viewer.kind === "open"}
                src={visible?.src ?? ""}
            />
        </MarkdownContext.Provider>
    );
}

export const Markdown = memo(MarkdownInner);

function CodeFence({ children }: ComponentProps<"pre"> & ExtraProps) {
    const streaming = useContext(MarkdownDocumentContext);
    const fence = parseMarkdownFence(children);

    return <CodeBlock className={styles.codeBlock} code={fence.code} language={fence.language} streaming={streaming} />;
}

function InlineCode({ children }: ComponentProps<"code"> & ExtraProps) {
    return <code className={styles.inlineCode}>{children}</code>;
}

function ListItem({ children, className, node, ...props }: ComponentProps<"li"> & ExtraProps) {
    // remark-gfm names a task item in the class list and gives a footnote its id,
    // so both must reach the DOM. The HAST node must not.
    void node;

    const task = className?.split(/\s+/).includes("task-list-item") ?? false;

    if (!task) {
        return (
            <li className={className} {...props}>
                {children}
            </li>
        );
    }

    const text = flattenText(children, (element) => element.type === TaskCheckbox)
        .replace(/\s+/g, " ")
        .trim();

    return (
        <li className={className} {...props}>
            <TaskTextContext.Provider value={text === "" ? undefined : text}>{children}</TaskTextContext.Provider>
        </li>
    );
}

function MarkdownImageElement({ alt, src, title }: ComponentProps<"img"> & ExtraProps) {
    const { openImage } = useContext(MarkdownContext);
    const insideLink = useContext(ImageLinkContext);
    const outcome = parseMarkdownImage({ alt, src, title });

    switch (outcome.kind) {
        case "alt-text":
            return <>{outcome.text}</>;
        case "image":
            return (
                <Image
                    alt={outcome.image.alt}
                    className={styles.image}
                    onOpen={
                        insideLink
                            ? undefined
                            : () => {
                                  openImage(outcome.image);
                              }
                    }
                    src={outcome.image.src}
                    title={outcome.image.title}
                />
            );
        case "none":
            return null;
    }
}

function MarkdownLink({ children, className, href, node, title, ...props }: ComponentProps<"a"> & ExtraProps) {
    const { onOpenLink } = useContext(MarkdownContext);
    const target = classifyMarkdownLink(href);
    // The HAST node is a renderer detail; the other attributes, such as the id and
    // aria-describedby of a footnote reference, belong in the DOM.
    void node;

    if (target.kind === "text") {
        return <>{children}</>;
    }

    if (target.kind === "fragment") {
        // A footnote reference stays inside the message. The hash router owns
        // `location.hash`, so a raw fragment would rewrite the route and a reload
        // would render RouteError; the link scrolls to the target itself instead.
        return (
            <ImageLinkContext.Provider value={true}>
                <a
                    {...props}
                    className={cn(styles.link, className)}
                    href={target.href}
                    onClick={(event) => {
                        event.preventDefault();
                        void focusFragmentTarget(target.href);
                    }}
                    title={title}
                >
                    {children}
                </a>
            </ImageLinkContext.Provider>
        );
    }

    const follow = (event: ReactMouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        onOpenLink?.(target.href);
    };

    return (
        <ImageLinkContext.Provider value={true}>
            <a
                {...props}
                className={cn(styles.link, className)}
                href={target.href}
                onAuxClick={(event) => {
                    // A middle click is the same link; without this it could open a
                    // second tab instead of reaching the host.
                    if (event.button === 1) {
                        follow(event);
                    }
                }}
                onClick={follow}
                title={title}
            >
                {children}
            </a>
        </ImageLinkContext.Provider>
    );
}

function MarkdownSpan({ children, className, node, ...props }: ComponentProps<"span"> & ExtraProps) {
    // The HAST node is a renderer detail and must not reach the DOM. The rest of the
    // attributes include the inline styles and aria-hidden of KaTeX spans.
    void node;

    const span = (
        <span className={className} {...props}>
            {children}
        </span>
    );

    // rehype-katex emits display math as a top-level katex-display span. It scrolls
    // sideways rather than widening the message.
    return className?.split(/\s+/).includes("katex-display") ? (
        <ScrollArea className={styles.mathScroll} label="Formula">
            {span}
        </ScrollArea>
    ) : (
        span
    );
}

function MarkdownTable({ children }: ComponentProps<"table"> & ExtraProps) {
    // The table scrolls sideways inside the shared overlay scroll area; the viewport
    // keeps the region name and, while the table overflows, the keyboard focus.
    return (
        <ScrollArea className={styles.tableScroll} label="Table">
            <table className={styles.table}>{children}</table>
        </ScrollArea>
    );
}

function TaskCheckbox({ checked }: ComponentProps<"input"> & ExtraProps) {
    const item = useContext(TaskTextContext);

    // A task checkbox is disabled and has no text of its own; the item text names
    // it, with the state as a fallback for an empty task.
    return (
        <input
            aria-label={item ?? (checked === true ? "Completed task" : "Open task")}
            checked={checked === true}
            disabled
            readOnly
            type="checkbox"
        />
    );
}
