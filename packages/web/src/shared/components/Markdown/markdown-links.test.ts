import { describe, expect, it } from "vitest";

import { classifyMarkdownLink } from "./markdown-links";

describe("classifyMarkdownLink", () => {
    it("treats an absent or empty URL as text", () => {
        expect(classifyMarkdownLink(undefined)).toEqual({ kind: "text" });
        expect(classifyMarkdownLink("")).toEqual({ kind: "text" });
    });

    it("keeps a fragment inside the message", () => {
        expect(classifyMarkdownLink("#note")).toEqual({ href: "#note", kind: "fragment" });
        expect(classifyMarkdownLink("#")).toEqual({ href: "#", kind: "fragment" });
    });

    it("sends every other URL to the host", () => {
        expect(classifyMarkdownLink("https://example.com/docs")).toEqual({
            href: "https://example.com/docs",
            kind: "external",
        });
        expect(classifyMarkdownLink("mailto:dev@example.com")).toEqual({
            href: "mailto:dev@example.com",
            kind: "external",
        });
    });
});
