import type { SessionModelInfo, SessionModelOption, SessionThinkingLevel } from "@pivia/protocol";

import { Fuzzy } from "@/shared/utils";

/** Filter and rank models using a provider-first fuzzy search string. */
export function filterModels(models: readonly SessionModelInfo[], query: string): readonly SessionModelInfo[] {
    return Fuzzy.filter(models, query, modelSearchText);
}

/** Stable identifier string (`provider/id`) for one {@link SessionModelInfo}. */
export function modelChoiceKey(model: SessionModelInfo): string {
    return `${model.provider}/${model.id}`;
}

/** Order models when search is empty: active model first, then sorted by provider name. */
export function orderModelsByProvider(
    models: readonly SessionModelInfo[],
    activeKey: null | string,
): readonly SessionModelInfo[] {
    const rest = models
        .filter((model) => modelChoiceKey(model) !== activeKey)
        .sort((left, right) => left.provider.localeCompare(right.provider));
    const active = activeKey === null ? undefined : models.find((model) => modelChoiceKey(model) === activeKey);
    return active === undefined ? rest : [active, ...rest];
}

/**
 * Derive selectable thinking levels for the active model from `SessionConfig.models`.
 *
 * Ensures the active `currentThinkingLevel` remains represented even when custom models omit it.
 */
export function resolveSupportedThinkingLevels(
    modelOptions: readonly SessionModelOption[],
    currentModel: null | SessionModelInfo,
    currentThinkingLevel: null | SessionThinkingLevel,
): readonly SessionThinkingLevel[] {
    if (currentModel !== null) {
        const key = modelChoiceKey(currentModel);
        const match = modelOptions.find((option) => modelChoiceKey(option.model) === key);
        if (match !== undefined && match.thinkingLevels.length > 0) {
            return match.thinkingLevels;
        }
    }
    return currentThinkingLevel !== null ? [currentThinkingLevel] : [];
}

function modelSearchText(model: SessionModelInfo): string {
    const name = model.name.length > 0 ? ` ${model.name}` : "";
    return `${model.provider} ${model.provider}/${model.id} ${model.provider} ${model.id}${name}`;
}
