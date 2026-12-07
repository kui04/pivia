import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";

import { normalizePath } from "./paths.ts";

describe("normalizePath", () => {
    it("expands a leading tilde", () => {
        expect(normalizePath("~", "linux")).toBe(homedir());
        expect(normalizePath("~/sessions", "linux")).toBe(posix.join(homedir(), "sessions"));
    });

    it("leaves a path without a tilde, drive, or scheme unchanged", () => {
        expect(normalizePath("/home/me/sessions", "linux")).toBe("/home/me/sessions");
        expect(normalizePath("relative/sessions", "linux")).toBe("relative/sessions");
        expect(normalizePath("", "linux")).toBe("");
    });

    it("turns a file URL into a filesystem path", () => {
        expect(normalizePath("file:///home/me/sessions", "linux")).toBe("/home/me/sessions");
    });

    it("converts a Windows shell drive path only on Windows", () => {
        expect(normalizePath("/c/Users/me/sessions", "win32")).toBe("C:\\Users\\me\\sessions");
        expect(normalizePath("/mnt/c/Users/me", "win32")).toBe("C:\\Users\\me");
        expect(normalizePath("/cygdrive/d/work", "win32")).toBe("D:\\work");
        expect(normalizePath("/c", "win32")).toBe("C:\\");
        expect(normalizePath("/c/Users/me/sessions", "linux")).toBe("/c/Users/me/sessions");
    });

    it("leaves a path Windows already understands alone", () => {
        expect(normalizePath("C:\\Users\\me", "win32")).toBe("C:\\Users\\me");
        expect(normalizePath("//server/share", "win32")).toBe("//server/share");
        expect(normalizePath("/not-a-drive/x", "win32")).toBe("/not-a-drive/x");
    });

    it("expands a backslash tilde only on Windows", () => {
        expect(normalizePath("~\\sessions", "win32")).toBe(win32.join(homedir(), "sessions"));
        expect(normalizePath("~\\sessions", "linux")).toBe("~\\sessions");
    });
});
