import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

/**
 * One completed top-level block, followed by the still-growing tail.
 *
 * `blocks.join("") + tail` is the source, and every block is non-empty. The
 * planner and its tests keep that partition.
 */
export type BlockwiseMarkdownPlan = {
    readonly blocks: readonly string[];
    readonly kind: "blockwise";
    readonly tail: string;
};

export type MarkdownBlockPlan = BlockwiseMarkdownPlan | WholeDocumentMarkdownPlan;

/** Per-message planner that reuses finished blocks while the source only grows. */
export type MarkdownBlockPlanner = {
    /**
     * Plans `source`. The same source returns the same plan object; a source that
     * extends the previous one reuses its finished blocks; any other source starts
     * over. Never throws: model output may end mid-construct.
     */
    plan(source: string): MarkdownBlockPlan;
};

/** One document to render: a completed block or the still-growing tail. */
export type MarkdownRenderSegment = {
    readonly kind: "closed" | "tail";
    readonly source: string;
};

/**
 * The whole source rendered as one document because a reference definition or a
 * footnote couples blocks that would otherwise render on their own.
 */
export type WholeDocumentMarkdownPlan = {
    readonly kind: "whole-document";
    readonly source: string;
};

/** State carried between tokens while the source only grows. */
type PlannerState = {
    /** Plan returned for `source`. */
    readonly plan: MarkdownBlockPlan;
    /** Source seen on the previous call, used to recognise that the next call only appends. */
    readonly source: string;
    /** Offset where the still-growing last top-level node starts. */
    readonly tailStart: number;
};

/**
 * Structural view of one mdast node.
 *
 * Block planning reads only the node type and its source offsets, so it does not
 * depend on the full mdast typings of every node kind.
 */
type ScannedNode = {
    readonly children?: readonly ScannedNode[] | undefined;
    readonly position?: { readonly start?: { readonly offset?: number | undefined } | undefined } | undefined;
    readonly type: string;
};

/** One parsed region: its top-level nodes, and whether they couple blocks through references. */
type ScannedRegion = {
    readonly couplesBlocks: boolean;
    readonly nodes: readonly ScannedNode[];
};

/**
 * Node types that make blocks depend on each other.
 *
 * A reference definition or a footnote definition can appear after its use, and a
 * use can appear before its definition, so neither side can render on its own. The
 * parser today resolves a reference only when its definition is in the same text,
 * which already yields a `definition` node; the reference kinds stay listed so a
 * parser change cannot silently drop the fallback.
 */
const COUPLING_TYPES: ReadonlySet<string> = new Set([
    "definition",
    "footnoteDefinition",
    "footnoteReference",
    "imageReference",
    "linkReference",
]);

/**
 * Creates a planner that cuts a streaming message at top-level node boundaries.
 *
 * @returns A planner whose results stay valid while the source only grows.
 */
export function createMarkdownBlockPlanner(): MarkdownBlockPlanner {
    let state: null | PlannerState = null;

    const remember = (plan: MarkdownBlockPlan, source: string, tailStart: number): MarkdownBlockPlan => {
        state = { plan, source, tailStart };
        return plan;
    };

    const planFrom = (
        source: string,
        regionStart: number,
        previousBlocks: readonly string[],
        previousIsWholeDocument: boolean,
    ): MarkdownBlockPlan => {
        // A whole-document fallback never becomes block-local again while the source
        // only grows, so skip the parse that could only confirm it.
        if (previousIsWholeDocument) {
            return remember({ kind: "whole-document", source }, source, 0);
        }

        const region = source.slice(regionStart);
        const scanned = scanRegion(region);

        if (scanned.couplesBlocks) {
            return remember({ kind: "whole-document", source }, source, 0);
        }

        const offsets = cutOffsets(scanned.nodes);
        if (offsets === null) {
            return remember({ blocks: previousBlocks, kind: "blockwise", tail: region }, source, regionStart);
        }

        const tailStart = regionStart + (offsets[offsets.length - 1] ?? 0);
        return remember(
            {
                blocks: [...previousBlocks, ...slicedBlocks(source, regionStart, offsets)],
                kind: "blockwise",
                tail: source.slice(tailStart),
            },
            source,
            tailStart,
        );
    };

    return {
        plan(source: string): MarkdownBlockPlan {
            const previous = state;
            if (previous !== null) {
                if (source === previous.source) {
                    return previous.plan;
                }
                if (source.startsWith(previous.source)) {
                    return planFrom(
                        source,
                        previous.tailStart,
                        previous.plan.kind === "blockwise" ? previous.plan.blocks : [],
                        previous.plan.kind === "whole-document",
                    );
                }
            }
            return planFrom(source, 0, [], false);
        },
    };
}

/**
 * Projects a plan into renderable documents.
 *
 * Only the last segment can still grow, and only while the message streams; a
 * whole-document plan is one growing segment because its blocks were never split.
 */
export function markdownRenderSegments(plan: MarkdownBlockPlan): readonly MarkdownRenderSegment[] {
    switch (plan.kind) {
        case "blockwise": {
            const closed: MarkdownRenderSegment[] = plan.blocks.map((source) => ({ kind: "closed", source }));
            return plan.tail === "" ? closed : [...closed, { kind: "tail", source: plan.tail }];
        }
        case "whole-document":
            return [{ kind: "tail", source: plan.source }];
    }
}

/** True when any node of the region couples blocks through a reference or a footnote. */
function couplesBlocks(nodes: readonly ScannedNode[]): boolean {
    for (const node of nodes) {
        if (COUPLING_TYPES.has(node.type)) {
            return true;
        }
        if (node.children !== undefined && couplesBlocks(node.children)) {
            return true;
        }
    }
    return false;
}

/**
 * Start offsets of the region's top-level nodes, or null when they cannot be trusted.
 *
 * The scan rejects a missing offset and a non-increasing offset, so every slice has a
 * positive length and the blocks partition the source.
 */
function cutOffsets(nodes: readonly ScannedNode[]): null | readonly number[] {
    if (nodes.length < 2) {
        return null;
    }
    const offsets: number[] = [];
    let previous = -1;
    for (const node of nodes) {
        const offset = node.position?.start?.offset;
        if (offset === undefined || offset <= previous) {
            return null;
        }
        offsets.push(offset);
        previous = offset;
    }
    return offsets;
}

/**
 * Parses a region that begins at a top-level block boundary.
 *
 * The extensions mirror the renderer's block-level ones; a construct added to
 * `Markdown.tsx` that can span lines must be added here too, or a block could be cut
 * inside it.
 *
 * A parser failure drops the region into the tail instead of failing the render,
 * because a partly written message is normal input here.
 */
function scanRegion(region: string): ScannedRegion {
    try {
        const tree = fromMarkdown(region, {
            extensions: [gfm(), math()],
            mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
        });
        const nodes = tree.children;
        return { couplesBlocks: couplesBlocks(nodes), nodes };
    } catch {
        return { couplesBlocks: false, nodes: [] };
    }
}

/**
 * Slices every top-level node of the region except the last one.
 *
 * The first slice starts at `regionStart`, so leading whitespace of the whole source
 * survives; a later region already begins at a node start.
 */
function slicedBlocks(source: string, regionStart: number, offsets: readonly number[]): string[] {
    const blocks: string[] = [];
    let start = regionStart;
    for (let index = 0; index < offsets.length - 1; index += 1) {
        const end = regionStart + (offsets[index + 1] ?? 0);
        blocks.push(source.slice(start, end));
        start = end;
    }
    return blocks;
}
