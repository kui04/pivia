import { bundledLanguagesInfo } from "shiki/langs";

/** One grammar that Shiki ships, with its id, aliases and dynamic import. */
export type Grammar = (typeof bundledLanguagesInfo)[number];

/**
 * Every grammar Shiki ships, keyed by id and alias.
 *
 * Only the main thread builds this index: it resolves a fence name to a canonical grammar
 * before it sends the id to the worker. The worker loads the grammar from the smaller
 * `bundledLanguagesBase` map and never needs the alias table.
 */
const grammars = new Map<string, Grammar>();
for (const grammar of bundledLanguagesInfo) {
    grammars.set(grammar.id, grammar);
    for (const alias of grammar.aliases ?? []) {
        grammars.set(alias, grammar);
    }
}

/** Resolves a fence name or alias to a Shiki grammar. */
export function resolveLanguage(language: string): Grammar | undefined {
    return grammars.get(language.toLowerCase());
}
