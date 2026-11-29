import { describe, expect, it } from "vitest";

import { parseDiffLines } from "./diff";

describe("parseDiffLines", () => {
    it("classifies hunk headers, added, removed and context rows", () => {
        const lines = parseDiffLines(["@@ -1,1 +1,1 @@", "-old", "+new", " context"]);

        expect(lines.map((line) => line.kind)).toEqual(["meta", "removed", "added", "context"]);
        expect(lines.map((line) => line.content)).toEqual(["@@ -1,1 +1,1 @@", "old", "new", "context"]);
    });

    it("closes a hunk by its counts so the next file headers stay plain", () => {
        const lines = parseDiffLines([
            "diff --git a/a.ts b/a.ts",
            "@@ -1 +1 @@",
            "-old",
            "+new",
            "diff --git a/b.ts b/b.ts",
            "--- a/b.ts",
            "+++ b/b.ts",
        ]);

        expect(lines[4]).toEqual({ content: "diff --git a/b.ts b/b.ts", kind: "meta" });
        expect(lines[5]).toEqual({ content: "--- a/b.ts", kind: "meta" });
        expect(lines[6]).toEqual({ content: "+++ b/b.ts", kind: "meta" });
    });

    it("keeps carriage returns out of CRLF diff rows", () => {
        const [line] = parseDiffLines(["+added\r"]);

        expect(line).toEqual({ content: "added", kind: "added" });
    });

    it("treats an omitted hunk count as one line", () => {
        const lines = parseDiffLines(["@@ -1 +1 @@", "-old", "+new", "--- a/b.ts"]);

        expect(lines[1]).toEqual({ content: "old", kind: "removed" });
        expect(lines[2]).toEqual({ content: "new", kind: "added" });
        expect(lines[3]).toEqual({ content: "--- a/b.ts", kind: "meta" });
    });
});
