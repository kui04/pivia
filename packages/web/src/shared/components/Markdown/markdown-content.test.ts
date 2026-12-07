import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { flattenText, parseMarkdownFence, parseMarkdownImage } from "./markdown-content";

describe("flattenText", () => {
    it("joins strings and numbers", () => {
        expect(flattenText(["a", 1, null, undefined, false])).toBe("a1");
    });

    it("walks nested elements", () => {
        expect(flattenText(createElement("span", null, "a", createElement("em", null, "b")))).toBe("ab");
    });

    it("drops an element the skip predicate names", () => {
        const checkbox = createElement("input", { type: "checkbox" });

        expect(flattenText(["Done ", checkbox], (element) => element.type === "input")).toBe("Done ");
    });
});

/** Builds the `code` child that react-markdown hands to a `pre` renderer. */
function fence(code: string, className?: string) {
    return parseMarkdownFence(createElement("code", { className }, code));
}

describe("parseMarkdownFence", () => {
    it("reads the language from the code class", () => {
        expect(fence("const a = 1;\n", "language-ts")).toEqual({ code: "const a = 1;", language: "ts" });
        expect(fence("const a = 1;\n", "hljs language-ts")).toEqual({ code: "const a = 1;", language: "ts" });
    });

    it("leaves a plain fence without a language", () => {
        expect(fence("plain\n")).toEqual({ code: "plain", language: undefined });
    });

    it("keeps a blank line the author wrote", () => {
        expect(fence("a\n\nb\n")).toEqual({ code: "a\n\nb", language: undefined });
    });

    it("normalizes CRLF before removing the closing newline", () => {
        expect(fence("a\r\nb\r\n")).toEqual({ code: "a\nb", language: undefined });
    });

    it("removes only the newline before the closing fence", () => {
        expect(fence("a\n\n")).toEqual({ code: "a\n", language: undefined });
    });

    it("falls back to the children when the code element is missing", () => {
        expect(parseMarkdownFence("plain")).toEqual({ code: "plain", language: undefined });
    });
});

describe("parseMarkdownImage", () => {
    it("drops an image with no source and no alt text", () => {
        expect(parseMarkdownImage({ alt: "", src: "" })).toEqual({ kind: "none" });
        expect(parseMarkdownImage({})).toEqual({ kind: "none" });
    });

    it("keeps the alt text when react-markdown emptied the source", () => {
        expect(parseMarkdownImage({ alt: "diagram", src: "" })).toEqual({ kind: "alt-text", text: "diagram" });
    });

    it("builds an image with its title", () => {
        expect(parseMarkdownImage({ alt: "A", src: "/a.png", title: "Caption" })).toEqual({
            image: { alt: "A", src: "/a.png", title: "Caption" },
            kind: "image",
        });
    });

    it("defaults a missing alt to an empty string", () => {
        expect(parseMarkdownImage({ src: "/a.png" })).toEqual({
            image: { alt: "", src: "/a.png", title: undefined },
            kind: "image",
        });
    });
});
