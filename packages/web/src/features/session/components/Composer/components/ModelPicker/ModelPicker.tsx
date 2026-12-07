import type { SessionModelInfo, SessionModelOption } from "@pivia/protocol";

import { Icon, ScrollArea } from "@components";
import { Bot, Check, Search } from "lucide-react";
import { memo, type ReactElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { isImeComposition } from "@/shared/utils";

import type { ComposerCommandSender } from "../../types";

import { PickerOptionLabel, PickerPopover, PickerStatus, useListboxNavigation } from "../PickerMenu";
import pickerStyles from "../PickerMenu/PickerMenu.module.css";
import { createProviderLogoCache, type ProviderLogoCache, type ProviderLogoState } from "./logos";
import styles from "./ModelPicker.module.css";
import { filterModels, modelChoiceKey, orderModelsByProvider } from "./models";

/** Props of {@link ModelPicker}. */
export interface ModelPickerProps {
    /** Active model reported by live {@link SessionState}. */
    readonly current: null | SessionModelInfo;
    /** Disables opening or selecting when the session runtime is unavailable. */
    readonly disabled?: boolean | undefined;
    /** Optional injected provider logo cache (defaults to shared module cache). */
    readonly logoCache?: ProviderLogoCache | undefined;
    /** Session model catalog delivered in `SessionConfig.models`. */
    readonly models: readonly SessionModelOption[];
    /** Surface command errors to the caller's notification channel. */
    readonly onError: (message: string) => void;
    readonly onOpenChange: (open: boolean) => void;
    /** Command dispatcher used to switch the active model. */
    readonly onSendCommand: ComposerCommandSender;
    /** Controlled popover open state owned by `Composer` so pickers stay mutually exclusive. */
    readonly open: boolean;
}

const defaultLogoCache = createProviderLogoCache();

interface ModelRowProps {
    readonly id: string;
    readonly index: number;
    readonly inUse: boolean;
    readonly lit: boolean;
    readonly logo: ProviderLogoState;
    readonly model: SessionModelInfo;
    readonly onChoose: (model: SessionModelInfo) => void;
    readonly onPoint: (index: number) => void;
}

function ProviderMark({
    logo,
    provider,
}: {
    readonly logo: ProviderLogoState;
    readonly provider: null | string;
}): ReactElement {
    return (
        <Icon className={styles.providerMark} size="no-container">
            {logo.kind === "svg" ? (
                <span
                    className={styles.providerMask}
                    data-provider={provider ?? undefined}
                    style={{
                        maskImage: `url("${logo.maskDataUrl}")`,
                        WebkitMaskImage: `url("${logo.maskDataUrl}")`,
                    }}
                />
            ) : (
                <Bot />
            )}
        </Icon>
    );
}

function useProviderLogo(provider: null | string, logoCache: ProviderLogoCache): ProviderLogoState {
    const cached = useMemo(() => (provider === null ? null : logoCache.getCached(provider)), [logoCache, provider]);
    const [loaded, setLoaded] = useState<{ readonly logo: ProviderLogoState; readonly provider: string } | null>(null);

    useEffect(() => {
        if (provider === null || cached !== null) {
            return;
        }
        let cancelled = false;
        void logoCache.load(provider).then((resolved) => {
            if (!cancelled) {
                setLoaded({ logo: resolved, provider });
            }
        });
        return () => {
            cancelled = true;
        };
    }, [cached, logoCache, provider]);

    if (cached !== null) {
        return cached;
    }
    if (loaded !== null && loaded.provider === provider) {
        return loaded.logo;
    }
    return { kind: "missing" };
}

function useProviderLogos(
    models: readonly SessionModelInfo[],
    logoCache: ProviderLogoCache,
): ReadonlyMap<string, ProviderLogoState> {
    const providers = useMemo(() => [...new Set(models.map((model) => model.provider))], [models]);
    const { cachedMap, pending } = useMemo(() => {
        const nextMap = new Map<string, ProviderLogoState>();
        const nextPending: string[] = [];
        for (const provider of providers) {
            const cached = logoCache.getCached(provider);
            if (cached === null) {
                nextPending.push(provider);
            } else {
                nextMap.set(provider, cached);
            }
        }
        return { cachedMap: nextMap, pending: nextPending };
    }, [logoCache, providers]);

    const [loadedMap, setLoadedMap] = useState<ReadonlyMap<string, ProviderLogoState>>(() => new Map());

    useEffect(() => {
        if (pending.length === 0) {
            return;
        }
        let cancelled = false;
        void Promise.all(pending.map(async (provider) => [provider, await logoCache.load(provider)] as const)).then(
            (resolved) => {
                if (cancelled) {
                    return;
                }
                setLoadedMap((prev) => {
                    const next = new Map(prev);
                    for (const [provider, state] of resolved) {
                        next.set(provider, state);
                    }
                    return next;
                });
            },
        );
        return () => {
            cancelled = true;
        };
    }, [logoCache, pending]);

    return useMemo(() => {
        if (loadedMap.size === 0) {
            return cachedMap;
        }
        const merged = new Map(cachedMap);
        for (const [provider, state] of loadedMap) {
            if (!merged.has(provider)) {
                merged.set(provider, state);
            }
        }
        return merged;
    }, [cachedMap, loadedMap]);
}

const ModelRow = memo(function ModelRow({
    id,
    index,
    inUse,
    lit,
    logo,
    model,
    onChoose,
    onPoint,
}: ModelRowProps): ReactElement {
    return (
        // Focus stays on the combobox input, which moves the highlight with the arrow keys.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events
        <div
            aria-selected={lit}
            className={pickerStyles.option}
            data-lit={lit}
            id={id}
            onClick={() => {
                onChoose(model);
            }}
            onMouseMove={() => {
                onPoint(index);
            }}
            role="option"
            tabIndex={-1}
        >
            <ProviderMark logo={logo} provider={model.provider} />
            <PickerOptionLabel title={`${model.provider}/${model.id}`}>{model.name}</PickerOptionLabel>
            {inUse ? (
                <Icon className={pickerStyles.checkIcon} size="no-container">
                    <Check />
                </Icon>
            ) : null}
        </div>
    );
});

interface ModelMenuProps {
    readonly activeKey: null | string;
    readonly logoCache: ProviderLogoCache;
    readonly models: readonly SessionModelInfo[];
    readonly onChoose: (model: SessionModelInfo) => void;
}

/**
 * Borderless footer trigger and searchable upward popover for switching the active session model.
 */
export function ModelPicker({
    current,
    disabled = false,
    logoCache = defaultLogoCache,
    models,
    onError,
    onOpenChange,
    onSendCommand,
    open,
}: ModelPickerProps): ReactElement {
    const activeLogo = useProviderLogo(current?.provider ?? null, logoCache);
    const activeKey = current === null ? null : modelChoiceKey(current);
    const modelInfos = useMemo(() => models.map((option) => option.model), [models]);

    const handleChoose = useCallback(
        (model: SessionModelInfo) => {
            onOpenChange(false);
            if (modelChoiceKey(model) === activeKey) {
                return;
            }
            void onSendCommand({
                modelId: model.id,
                provider: model.provider,
                type: "set_model",
            }).catch((cause: unknown) => {
                onError(cause instanceof Error ? cause.message : String(cause));
            });
        },
        [activeKey, onError, onOpenChange, onSendCommand],
    );

    const modelLabel = current?.name ?? "Model";

    return (
        <PickerPopover
            dialogLabel="Model picker"
            disabled={disabled}
            label={`Model: ${modelLabel}`}
            onOpenChange={onOpenChange}
            open={open}
            pillClassName={styles.trigger}
            popupClassName={styles.popup}
            title={current === null ? "Model" : `${current.provider}/${current.id}`}
            triggerChildren={
                <>
                    <ProviderMark logo={activeLogo} provider={current?.provider ?? null} />
                    <span className={pickerStyles.triggerLabel}>{modelLabel}</span>
                </>
            }
        >
            <ModelMenu activeKey={activeKey} logoCache={logoCache} models={modelInfos} onChoose={handleChoose} />
        </PickerPopover>
    );
}

function ModelMenu({ activeKey, logoCache, models, onChoose }: ModelMenuProps): ReactElement {
    const [query, setQuery] = useState("");
    const searchRef = useRef<HTMLInputElement | null>(null);
    const listId = `${useId()}-models`;

    const logos = useProviderLogos(models, logoCache);

    const shown = useMemo(() => {
        const trimmed = query.trim();
        return trimmed.length === 0 ? orderModelsByProvider(models, activeKey) : filterModels(models, trimmed);
    }, [activeKey, models, query]);

    const { litIndex, move, resetCursor, setHovered } = useListboxNavigation({
        itemCount: shown.length,
        listId,
        scrollKey: query,
    });

    useEffect(() => {
        searchRef.current?.focus({ preventScroll: true });
    }, []);

    return (
        <div className={styles.menu}>
            <div className={styles.searchRow}>
                <Icon size="no-container">
                    <Search />
                </Icon>
                <input
                    aria-activedescendant={litIndex < 0 ? undefined : `${listId}-${litIndex}`}
                    aria-autocomplete="list"
                    aria-controls={listId}
                    aria-expanded
                    aria-label="Search models"
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    className={styles.searchInput}
                    enterKeyHint="search"
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setHovered(null);
                        resetCursor();
                    }}
                    onKeyDown={(event) => {
                        const composing = isImeComposition(event.nativeEvent);
                        if (event.key === "ArrowDown") {
                            event.preventDefault();
                            move(1);
                        } else if (event.key === "ArrowUp") {
                            event.preventDefault();
                            move(-1);
                        } else if (event.key === "Enter" && !composing) {
                            const picked =
                                litIndex < 0
                                    ? activeKey === null
                                        ? shown[0]
                                        : models.find((model) => modelChoiceKey(model) === activeKey)
                                    : shown[litIndex];
                            if (picked !== undefined) {
                                event.preventDefault();
                                onChoose(picked);
                            }
                        }
                    }}
                    placeholder="Search models"
                    ref={searchRef}
                    role="combobox"
                    spellCheck={false}
                    type="search"
                    value={query}
                />
            </div>
            <ScrollArea
                className={pickerStyles.scroll}
                contentClassName={pickerStyles.content}
                label="Models"
                viewportClassName={pickerStyles.viewport}
                viewportTabIndex={-1}
            >
                <div
                    aria-label="Models"
                    className={pickerStyles.listbox}
                    id={listId}
                    onMouseLeave={() => {
                        setHovered(null);
                    }}
                    role="listbox"
                    tabIndex={-1}
                >
                    {shown.length === 0 ? (
                        <PickerStatus message={models.length === 0 ? "No models available." : "No matching models."} />
                    ) : (
                        shown.map((model, index) => {
                            const key = modelChoiceKey(model);
                            return (
                                <ModelRow
                                    id={`${listId}-${index}`}
                                    index={index}
                                    inUse={key === activeKey}
                                    key={key}
                                    lit={index === litIndex}
                                    logo={logos.get(model.provider) ?? { kind: "missing" }}
                                    model={model}
                                    onChoose={onChoose}
                                    onPoint={setHovered}
                                />
                            );
                        })
                    )}
                </div>
            </ScrollArea>
        </div>
    );
}
