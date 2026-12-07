/*
 * Public entry point for the browser-safe helpers in this directory.
 *
 * Subsystems such as `toast` keep their own modules because a barrel export would
 * pull React and Base UI into every importer.
 */
export { stripAnsi } from "./ansi";
export { isImeComposition, normalizeWheelDelta, prefersReducedMotion } from "./browser";
export { Clipboard, type ClipboardActions } from "./clipboard";
export { cn } from "./cn";
export { Formatter } from "./format";
export { Fuzzy, type FuzzyMatch } from "./fuzzy";
