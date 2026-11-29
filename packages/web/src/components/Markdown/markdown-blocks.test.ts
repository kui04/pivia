import { describe, expect, it } from "vitest";

import {
    type BlockwiseMarkdownPlan,
    createMarkdownBlockPlanner,
    type MarkdownBlockPlan,
    markdownRenderSegments,
} from "./markdown-blocks";

/** Narrows a plan that the test expects to render block by block. */
function blockwise(plan: MarkdownBlockPlan): BlockwiseMarkdownPlan {
    if (plan.kind !== "blockwise") {
        throw new Error("Expected a blockwise plan");
    }
    return plan;
}

/**
 * The plan is a partition, so no character may be lost or duplicated across the pieces.
 *
 * Every case below goes through this check; a boundary rule that drops or repeats text
 * fails even when the expected pieces match.
 */
function expectPartition(source: string, plan: MarkdownBlockPlan): void {
    if (plan.kind === "whole-document") {
        expect(plan.source).toBe(source);
        return;
    }
    expect(plan.blocks.join("") + plan.tail).toBe(source);
    for (const block of plan.blocks) {
        expect(block).not.toBe("");
    }
}

/** Plans a source once, the way a freshly mounted message does. */
function planOnce(source: string): MarkdownBlockPlan {
    return createMarkdownBlockPlanner().plan(source);
}

describe("createMarkdownBlockPlanner", () => {
    it("keeps an empty source in the tail", () => {
        const plan = planOnce("");

        expect(plan).toEqual({ blocks: [], kind: "blockwise", tail: "" });
    });

    it("keeps a single incomplete paragraph in the tail", () => {
        const source = "The answer is still growing";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual([]);
        expect(plan.tail).toBe(source);
        expectPartition(source, plan);
    });

    it("closes all but the last top-level block", () => {
        const source = "First paragraph.\n\nSecond paragraph.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["First paragraph.\n\n"]);
        expect(plan.tail).toBe("Second paragraph.");
        expectPartition(source, plan);
    });

    it("keeps a loose list in one block", () => {
        const source = "- one\n\n- two\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["- one\n\n- two\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps an ordered list whose items repeat the same marker in one block", () => {
        const source = "1. one\n\n1. two\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["1. one\n\n1. two\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps a nested list and its continuation in one block", () => {
        const source = "- one\n\n    continued\n\n    - nested\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["- one\n\n    continued\n\n    - nested\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps an indented code block across its blank line", () => {
        const source = "Before.\n\n    a\n\n    b\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["Before.\n\n", "    a\n\n    b\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("cuts between two blockquotes the whole document also keeps separate", () => {
        const source = "> one\n\n> two\n\nAfter.";
        const plan = blockwise(planOnce(source));

        // A plain blank line ends a blockquote, so the whole document renders two of
        // them and the split agrees; a `>` continuation line is not blank, so it never
        // cuts there.
        expect(plan.blocks).toEqual(["> one\n\n", "> two\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps a fenced code block across its blank line", () => {
        const source = "Before.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["Before.\n\n", "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps a display math block across its blank line", () => {
        const source = "Before.\n\n$$\na = b\n\nc = d\n$$\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["Before.\n\n", "$$\na = b\n\nc = d\n$$\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps a table in one block", () => {
        const source = "| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["| a | b |\n| --- | --- |\n| 1 | 2 |\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("requires one document when a reference definition appears", () => {
        const source = "See [docs][1].\n\n[1]: https://example.com";
        const plan = planOnce(source);

        expect(plan).toEqual({ kind: "whole-document", source });
        expectPartition(source, plan);
    });

    it("requires one document when a footnote definition appears", () => {
        const source = "Text[^1].\n\n[^1]: The note.";
        const plan = planOnce(source);

        expect(plan).toEqual({ kind: "whole-document", source });
        expectPartition(source, plan);
    });

    it("keeps inline links in blocks", () => {
        const source = "See [docs](https://example.com).\n\nAfter.";
        const plan = blockwise(planOnce(source));

        expect(plan.blocks).toEqual(["See [docs](https://example.com).\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("returns the cached plan when the same source arrives twice", () => {
        const planner = createMarkdownBlockPlanner();
        const source = "First.\n\nSecond.";

        expect(planner.plan(source)).toBe(planner.plan(source));
    });

    it("matches a fresh plan at every prefix", () => {
        const source = [
            "# Title",
            "",
            "- one",
            "",
            "- two",
            "",
            "```ts",
            "const a = 1;",
            "",
            "const b = 2;",
            "```",
            "",
            "| a | b |",
            "| --- | --- |",
            "| 1 | 2 |",
            "",
            "> quoted",
            "",
            "Last paragraph.",
        ].join("\n");

        const incremental = createMarkdownBlockPlanner();
        for (let length = 0; length <= source.length; length += 1) {
            const prefix = source.slice(0, length);
            const plan = incremental.plan(prefix);

            expect(plan).toEqual(planOnce(prefix));
            expectPartition(prefix, plan);
        }
    });

    it("never changes a closed block when the source grows", () => {
        const source = "First.\n\nSecond.\n\n```\ncode\n```\n\nLast.";
        const planner = createMarkdownBlockPlanner();
        let previous: MarkdownBlockPlan | null = null;

        for (let length = 0; length <= source.length; length += 1) {
            const plan = planner.plan(source.slice(0, length));
            if (previous !== null && previous.kind === "blockwise" && plan.kind === "blockwise") {
                const stable = Math.min(previous.blocks.length, plan.blocks.length);
                expect(plan.blocks.slice(0, stable)).toEqual(previous.blocks.slice(0, stable));
            }
            previous = plan;
        }
    });

    it("starts from scratch when the source is replaced", () => {
        const planner = createMarkdownBlockPlanner();
        planner.plan("First message.\n\nStill here.");

        const replaced = "A different message.\n\nWith two blocks.";
        expect(planner.plan(replaced)).toEqual(planOnce(replaced));
    });

    it("reuses the block array while no block closes", () => {
        const planner = createMarkdownBlockPlanner();
        const first = blockwise(planner.plan("First.\n\nSecond"));
        const second = blockwise(planner.plan("First.\n\nSecond line"));

        expect(second.blocks).toBe(first.blocks);
        expect(second.tail).toBe("Second line");
    });

    it("requires one document when a definition precedes its use", () => {
        const source = "[1]: https://example.com\n\nSee [docs][1].";
        const plan = planOnce(source);

        expect(plan).toEqual({ kind: "whole-document", source });
        expectPartition(source, plan);
    });

    it("does not require one document when the only definition sits in a fence", () => {
        const source = "See [docs][1].\n\n```\n[1]: https://example.com\n```\n\nAfter.";
        const plan = blockwise(planOnce(source));

        // A reference without a definition stays literal text in the same parse, so the
        // blocks render exactly what the whole document would.
        expect(plan.blocks).toEqual(["See [docs][1].\n\n", "```\n[1]: https://example.com\n```\n\n"]);
        expect(plan.tail).toBe("After.");
        expectPartition(source, plan);
    });

    it("keeps coupling after a footnote definition appears and the source grows", () => {
        const planner = createMarkdownBlockPlanner();
        expect(planner.plan("Text[^1].").kind).toBe("blockwise");

        const source = "Text[^1].\n\n[^1]: The note.\n\nAfter.";
        const plan = planner.plan(source);

        expect(plan).toEqual({ kind: "whole-document", source });
        expectPartition(source, plan);
    });

    it("keeps coupling after a reference appears and the source grows", () => {
        const planner = createMarkdownBlockPlanner();
        const first = "See [docs][1].";
        expect(planner.plan(first).kind).toBe("blockwise");

        const second = `${first}\n\n[1]: https://example.com\n\nAfter.`;
        const plan = planner.plan(second);

        expect(plan).toEqual({ kind: "whole-document", source: second });
        expectPartition(second, plan);
    });
});

describe("markdownRenderSegments", () => {
    it("marks a non-empty tail as growing", () => {
        expect(markdownRenderSegments({ blocks: ["First.\n\n"], kind: "blockwise", tail: "Second." })).toEqual([
            { kind: "closed", source: "First.\n\n" },
            { kind: "tail", source: "Second." },
        ]);
    });

    it("marks every segment closed when the tail is empty", () => {
        expect(markdownRenderSegments({ blocks: ["First.\n\n"], kind: "blockwise", tail: "" })).toEqual([
            { kind: "closed", source: "First.\n\n" },
        ]);
    });

    it("marks a whole-document plan as one growing segment", () => {
        expect(markdownRenderSegments({ kind: "whole-document", source: "See [docs][1]." })).toEqual([
            { kind: "tail", source: "See [docs][1]." },
        ]);
    });
});
