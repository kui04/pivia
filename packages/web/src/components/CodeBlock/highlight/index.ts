/*
 * The highlight API for a code block.
 *
 * `engine.ts` and `worker.ts` stay internal: the engine loads Shiki and its WASM, and
 * re-exporting it here would pull both into the main-thread bundle instead of the worker.
 */
export {
    createWorkerHighlightExecutor,
    highlight,
    type HighlightExecutor,
    type HighlightOptions,
    type HighlightResult,
    type HighlightWorkerPort,
    setHighlightExecutorForTests,
} from "./executor";
export { type Grammar, resolveLanguage } from "./languages";
export {
    type HighlightJob,
    type HighlightToken,
    type HighlightTokenLine,
    type HighlightTokenLines,
    type HighlightWorkerRequest,
    type HighlightWorkerResponse,
    parseHighlightWorkerRequest,
    parseHighlightWorkerResponse,
} from "./protocol";
