import type { ThemedToken } from "shiki";

import darkPlus from "@shikijs/themes/dark-plus";
import lightPlus from "@shikijs/themes/light-plus";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";
import { bundledLanguagesBase } from "shiki/langs";

import type { HighlightToken, HighlightTokenLines } from "./protocol";

/** A canonical grammar id together with the highlighter core that loaded it. */
export type PreparedGrammar = {
    readonly core: HighlighterCore;
    readonly grammarId: string;
};

type GrammarLoader = (typeof bundledLanguagesBase)[string];

let highlighter: Promise<HighlighterCore> | undefined;
const grammarLoads = new Map<string, Promise<void>>();

/**
 * Loads the Shiki core and the requested canonical grammar id.
 *
 * The main thread resolves aliases and sends the canonical id, so this module reads the
 * smaller loader map instead of building the full grammar index again. Returns undefined
 * when Shiki does not ship that id. A failed load is not cached, so the next call can retry.
 */
export async function prepareHighlightGrammar(grammarId: string): Promise<PreparedGrammar | undefined> {
    const load = bundledLanguagesBase[grammarId];
    if (load === undefined) {
        return undefined;
    }

    const core = await getHighlighter();
    await loadGrammar(core, grammarId, load);
    return { core, grammarId };
}

/**
 * Tokenizes code with a grammar that {@link prepareHighlightGrammar} already loaded.
 *
 * The `PreparedGrammar` value is the proof that both the core and the grammar are ready;
 * a raw string would let a caller reach the tokenizer before either was loaded.
 */
export function tokenizePreparedGrammar(code: string, prepared: PreparedGrammar): HighlightTokenLines {
    const result = prepared.core.codeToTokens(code, {
        defaultColor: false,
        lang: prepared.grammarId,
        themes: { dark: "dark-plus", light: "light-plus" },
    });
    return result.tokens.map((line) => line.map(projectToken));
}

function getHighlighter(): Promise<HighlighterCore> {
    highlighter ??= createHighlighterCore({
        // The inlined wasm keeps the engine exact without a separate asset request.
        engine: createOnigurumaEngine(import("shiki/wasm")),
        langs: [],
        themes: [lightPlus, darkPlus],
    }).catch((error: unknown) => {
        // Retry on the next call instead of caching the failure.
        highlighter = undefined;
        throw error;
    });
    return highlighter;
}

async function loadGrammar(core: HighlighterCore, grammarId: string, loader: GrammarLoader): Promise<void> {
    let load = grammarLoads.get(grammarId);

    if (load === undefined) {
        load = core
            .loadLanguage(loader())
            .then(() => undefined)
            .catch((error: unknown) => {
                // Retry on the next call instead of caching the failure.
                grammarLoads.delete(grammarId);
                throw error;
            });
        grammarLoads.set(grammarId, load);
    }

    await load;
}

function projectToken(token: ThemedToken): HighlightToken {
    if (token.htmlStyle === undefined) {
        return { content: token.content, offset: token.offset };
    }
    return {
        content: token.content,
        htmlStyle: token.htmlStyle,
        offset: token.offset,
    };
}
