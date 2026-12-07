import type { SessionId, SessionState } from "@pivia/protocol";

import {
    AlertDialog,
    Button,
    Icon,
    IconButton,
    Menu,
    MenuItem,
    MenuSeparator,
    Popover,
    PopoverContent,
    PopoverTrigger,
    Tabular,
} from "@components";
import {
    Check,
    Copy,
    EllipsisVertical,
    GitBranch,
    Minimize2,
    PanelLeft,
    Pencil,
    RefreshCw,
    Unplug,
    X,
} from "lucide-react";
import {
    type ComponentProps,
    type DragEvent,
    type DragEventHandler,
    memo,
    type ReactElement,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import type { CachedSessionEntry } from "@/core/cache";

import { showError } from "@/core/toast";
import { Clipboard, Formatter } from "@/shared/utils";

import { type SessionStatsSummary, summarizeSessionStats } from "../../store";
import styles from "./Topbar.module.css";

const CONTEXT_ERROR_PERCENT = 90;
const CONTEXT_WARNING_PERCENT = 70;
const EMPTY_ENTRIES: readonly CachedSessionEntry[] = [];
const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Props for {@link Topbar}. */
export interface TopbarProps {
    readonly closing?: boolean | undefined;
    readonly compacting?: boolean | undefined;
    readonly draggable?: boolean | undefined;
    readonly entries?: readonly CachedSessionEntry[] | undefined;
    readonly focused?: boolean | undefined;
    readonly headingLevel?: 1 | 2 | undefined;
    readonly onClosePanel?: (() => void) | undefined;
    readonly onCompactSession?: ((id: SessionId) => void) | undefined;
    readonly onCopySessionId?: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly onDetachSession?: ((id: SessionId) => void) | undefined;
    readonly onDragEnd?: DragEventHandler<HTMLElement> | undefined;
    readonly onDragStart?: ((event: DragEvent<HTMLElement>) => void) | undefined;
    readonly onOpenTree?: ((id: SessionId) => void) | undefined;
    readonly onReattachSession?: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly onRenameSession?: ((id: SessionId) => void) | undefined;
    readonly onToggleSidebar: () => void;
    readonly panelCount?: number | undefined;
    readonly runtimeReady?: boolean | undefined;
    readonly session: null | TopbarSessionInfo;
    readonly showSidebarToggle?: boolean | undefined;
    readonly sidebarExpanded: boolean;
    readonly sidebarHasPopup?: boolean | undefined;
    readonly state?: null | SessionState | undefined;
}

/** Minimal session identity shown by {@link Topbar}. */
export interface TopbarSessionInfo {
    readonly cwd: string;
    readonly id: SessionId;
    readonly title: string;
}

type AlertDialogOpenChange = NonNullable<ComponentProps<typeof AlertDialog>["onOpenChange"]>;
type ContextTone = "error" | "normal" | "unknown" | "warning";

/**
 * Header bar of a workspace session panel.
 *
 * Keeps the header strip minimal (optional sidebar toggle, panel title, Context / `/session`
 * dashboard popover trigger, and overflow session/panel menu) without repeating composer telemetry.
 */
export const Topbar = memo(TopbarInner);

function ContextDashboardContent({
    closing,
    compacting,
    onCompact,
    onCopySessionId,
    runtimeReady,
    sessionId,
    state,
    stats,
}: {
    readonly closing: boolean;
    readonly compacting: boolean;
    readonly onCompact: (() => void) | undefined;
    readonly onCopySessionId: ((id: SessionId) => Promise<void> | void) | undefined;
    readonly runtimeReady: boolean;
    readonly sessionId: SessionId;
    readonly state: null | SessionState;
    readonly stats: SessionStatsSummary;
}): ReactElement {
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!copied) {
            return;
        }
        const timer = setTimeout(() => {
            setCopied(false);
        }, 1200);
        return () => {
            clearTimeout(timer);
        };
    }, [copied]);

    const contextUsage = state?.contextUsage ?? null;
    const contextWindow = contextUsage?.contextWindow ?? state?.model?.contextWindow ?? 0;
    const usedTokens = contextUsage?.tokens ?? null;
    const percent = contextUsage?.percent ?? null;
    const tone = resolveContextTone(percent);
    const freeTokens = usedTokens !== null && contextWindow > 0 ? Math.max(0, contextWindow - usedTokens) : null;
    const clampedWidth = percent === null ? 0 : Math.min(100, Math.max(0, percent));

    const ratioText =
        contextWindow > 0
            ? `${usedTokens === null ? "--" : Formatter.compactTokenCount(usedTokens)} of ${Formatter.compactTokenCount(contextWindow)} tokens`
            : usedTokens === null
              ? "Waiting for usage"
              : `${Formatter.compactTokenCount(usedTokens)} tokens`;

    const handleCopy = (): void => {
        const copyAction = onCopySessionId !== undefined ? onCopySessionId(sessionId) : Clipboard.copy(sessionId);
        void Promise.resolve(copyAction)
            .then(() => {
                setCopied(true);
            })
            .catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: `copy-session-id-error-${sessionId}`,
                    title: "Cannot copy session ID",
                });
            });
    };

    // TODO(protocol): surface Instructions vs Conversation breakdown, cacheWarmingStatus, cacheWaste,
    // and provider usage quotas once @pivia/protocol exposes them.

    return (
        <div className={styles.dashboard}>
            <section className={styles.section}>
                <div className={styles.edgeRow}>
                    <span className={styles.sectionTitle}>Context Window</span>
                    {onCompact === undefined ? null : (
                        <Button
                            className={styles.compactButton}
                            disabled={!runtimeReady || compacting || closing}
                            onClick={onCompact}
                            size="md"
                            type="button"
                            variant="ghost"
                        >
                            <Icon size="sm">
                                <Minimize2 />
                            </Icon>
                            {compacting ? "Compacting..." : "Compact"}
                        </Button>
                    )}
                </div>

                <div className={styles.heroRow}>
                    <Tabular className={styles.heroPercent} data-tone={tone}>
                        {percent === null ? "Unknown usage" : `${percent.toFixed(1)}% used`}
                    </Tabular>
                    <Tabular className={styles.mutedValue}>{ratioText}</Tabular>
                </div>

                <div
                    aria-label="Context usage"
                    aria-valuemax={100}
                    aria-valuemin={0}
                    aria-valuenow={percent === null ? undefined : Math.round(clampedWidth)}
                    className={styles.progressTrack}
                    role="progressbar"
                >
                    <div className={styles.progressFill} data-tone={tone} style={{ inlineSize: `${clampedWidth}%` }} />
                </div>

                {freeTokens !== null || state?.autoCompactionEnabled ? (
                    <div className={styles.edgeRow}>
                        <Tabular className={styles.mutedLabel}>
                            {freeTokens === null ? "" : `${Formatter.compactTokenCount(freeTokens)} free`}
                        </Tabular>
                        {state?.autoCompactionEnabled ? <span className={styles.mutedValue}>Auto-compact</span> : null}
                    </div>
                ) : null}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>Session Usage</div>

                <div className={styles.kpiStrip}>
                    <div className={styles.kpiCell}>
                        <span className={styles.kpiLabel}>Messages</span>
                        <Tabular className={styles.kpiValue}>{String(stats.totalMessages)}</Tabular>
                    </div>
                    <div className={styles.kpiCellCenter}>
                        <span className={styles.kpiLabel}>Tokens</span>
                        <Tabular className={styles.kpiValue}>{Formatter.compactTokenCount(stats.totalTokens)}</Tabular>
                    </div>
                    <div className={styles.kpiCellEnd}>
                        <span className={styles.kpiLabel}>Cost</span>
                        <Tabular className={styles.kpiValue}>{`$${stats.cost.toFixed(3)}`}</Tabular>
                    </div>
                </div>

                <div className={styles.stackRows}>
                    <div className={styles.edgeRow}>
                        <span className={styles.mutedLabel}>Turns &amp; tools</span>
                        <Tabular className={styles.rowValue}>
                            {`${stats.userMessages} user · ${stats.assistantMessages} asst · ${stats.toolCalls} ${stats.toolCalls === 1 ? "tool" : "tools"}`}
                        </Tabular>
                    </div>
                    <div className={styles.edgeRow}>
                        <span className={styles.mutedLabel}>
                            Input
                            {stats.cacheHitRate === null ? "" : ` (${Math.round(stats.cacheHitRate)}% cached)`}
                        </span>
                        <Tabular className={styles.rowValue}>{Formatter.compactTokenCount(stats.promptTokens)}</Tabular>
                    </div>
                    <div className={styles.edgeRow}>
                        <span className={styles.mutedLabel}>Output</span>
                        <Tabular className={styles.rowValue}>{Formatter.compactTokenCount(stats.output)}</Tabular>
                    </div>
                </div>

                {stats.models.length > 0 ? (
                    <div className={styles.modelList}>
                        {stats.models.map((entry) => (
                            <ModelCostRow entry={entry} key={entry.key} />
                        ))}
                    </div>
                ) : null}
            </section>

            <footer className={styles.footer}>
                <span className={styles.mutedLabel}>Session</span>
                <div className={styles.sessionGroup}>
                    <span className={styles.sessionId} title={sessionId}>
                        {sessionId}
                    </span>
                    <IconButton
                        className={styles.copyButton}
                        label={copied ? "Copied session ID" : "Copy session ID"}
                        onClick={handleCopy}
                        size="sm"
                        type="button"
                    >
                        {copied ? <Check /> : <Copy />}
                    </IconButton>
                </div>
            </footer>
        </div>
    );
}

function ContextRingGauge({
    percent,
    tone,
}: {
    readonly percent: null | number;
    readonly tone: ContextTone;
}): ReactElement {
    const clamped = percent === null ? 0 : Math.min(100, Math.max(0, percent));
    const offset = RING_CIRCUMFERENCE * (1 - clamped / 100);

    return (
        <svg aria-hidden="true" className={styles.ring} viewBox="0 0 20 20">
            <circle className={styles.ringTrack} cx={10} cy={10} r={RING_RADIUS} />
            <circle
                className={styles.ringFill}
                cx={10}
                cy={10}
                data-tone={tone}
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={offset}
                transform="rotate(-90 10 10)"
            />
        </svg>
    );
}

function ModelCostRow({ entry }: { readonly entry: SessionStatsSummary["models"][number] }): ReactElement {
    return (
        <div className={styles.edgeRow}>
            <span className={styles.modelKey} title={entry.key}>
                {entry.key}
            </span>
            <span className={styles.modelMetrics}>
                <Tabular className={styles.modelTokens}>{Formatter.compactTokenCount(entry.tokens)}</Tabular>
                <Tabular className={styles.modelCost}>{`$${entry.cost.toFixed(3)}`}</Tabular>
            </span>
        </div>
    );
}

function resolveContextTone(percent: null | number): ContextTone {
    if (percent === null) {
        return "unknown";
    }
    if (percent > CONTEXT_ERROR_PERCENT) {
        return "error";
    }
    if (percent > CONTEXT_WARNING_PERCENT) {
        return "warning";
    }
    return "normal";
}

function TopbarInner({
    closing = false,
    compacting = false,
    draggable = false,
    entries = EMPTY_ENTRIES,
    focused = true,
    headingLevel = 1,
    onClosePanel,
    onCompactSession,
    onCopySessionId,
    onDetachSession,
    onDragEnd,
    onDragStart,
    onOpenTree,
    onReattachSession,
    onRenameSession,
    onToggleSidebar,
    panelCount = 1,
    runtimeReady = false,
    session,
    showSidebarToggle = true,
    sidebarExpanded,
    sidebarHasPopup = false,
    state = null,
}: TopbarProps): ReactElement {
    const [contextOpen, setContextOpen] = useState(false);
    const [reattachOpen, setReattachOpen] = useState(false);
    const [reattaching, setReattaching] = useState(false);
    const reattachingRef = useRef(false);

    const titleText = session?.title ?? "No session selected";
    const disambiguate = panelCount > 1 ? ` (${titleText})` : "";
    const Heading = headingLevel === 1 ? "h1" : "h2";
    const showClosePanel = onClosePanel !== undefined && panelCount > 1;
    const showMenu = session !== null || showClosePanel;
    const menuLabel = session === null ? `Panel actions${disambiguate}` : `Session actions${disambiguate}`;

    const contextUsage = state?.contextUsage ?? null;
    const contextPercent = contextUsage?.percent ?? null;
    const contextTone = resolveContextTone(contextPercent);
    const contextTriggerLabel =
        contextPercent === null
            ? `Session context and usage${disambiguate}`
            : `Context ${contextPercent.toFixed(1)}% used${disambiguate}`;

    const stats = useMemo(
        () => (contextOpen && session !== null ? summarizeSessionStats(entries) : null),
        [contextOpen, entries, session],
    );

    const handleReattachOpenChange = useCallback<AlertDialogOpenChange>((nextOpen, eventDetails) => {
        if (reattachingRef.current && !nextOpen) {
            eventDetails.cancel();
            return;
        }
        setReattachOpen(nextOpen);
    }, []);

    const handleConfirmReattach = useCallback(() => {
        if (session === null || onReattachSession === undefined || reattachingRef.current) {
            return;
        }
        reattachingRef.current = true;
        setReattaching(true);
        void Promise.resolve(onReattachSession(session.id))
            .then(() => {
                setReattachOpen(false);
            })
            .catch((error: unknown) => {
                showError({
                    description: error instanceof Error ? error.message : String(error),
                    id: `reattach-session-error-${session.id}`,
                    title: "Cannot reattach session",
                });
            })
            .finally(() => {
                reattachingRef.current = false;
                setReattaching(false);
            });
    }, [onReattachSession, session]);

    const content = (
        <>
            {showSidebarToggle ? (
                <IconButton
                    aria-expanded={sidebarExpanded}
                    aria-haspopup={sidebarHasPopup ? "dialog" : undefined}
                    label={sidebarExpanded ? "Hide sessions" : "Show sessions"}
                    onClick={onToggleSidebar}
                    type="button"
                >
                    <PanelLeft />
                </IconButton>
            ) : null}

            <Heading
                className={styles.title}
                draggable={draggable || undefined}
                onDragEnd={draggable ? onDragEnd : undefined}
                onDragStart={draggable ? onDragStart : undefined}
                title={session !== null && session.cwd !== "" ? session.cwd : undefined}
            >
                {titleText}
            </Heading>

            <div className={styles.actions}>
                {session === null ? null : (
                    <Popover onOpenChange={setContextOpen} open={contextOpen}>
                        <PopoverTrigger
                            render={
                                <IconButton label={contextTriggerLabel} type="button">
                                    <ContextRingGauge percent={contextPercent} tone={contextTone} />
                                </IconButton>
                            }
                        />
                        <PopoverContent
                            align="end"
                            aria-label="Session context and usage"
                            className={styles.contextPopup}
                            side="bottom"
                            sideOffset={6}
                        >
                            {stats === null ? null : (
                                <ContextDashboardContent
                                    closing={closing}
                                    compacting={compacting}
                                    onCompact={
                                        onCompactSession === undefined
                                            ? undefined
                                            : () => {
                                                  onCompactSession(session.id);
                                              }
                                    }
                                    onCopySessionId={onCopySessionId}
                                    runtimeReady={runtimeReady}
                                    sessionId={session.id}
                                    state={state}
                                    stats={stats}
                                />
                            )}
                        </PopoverContent>
                    </Popover>
                )}

                {showMenu ? (
                    <Menu
                        align="end"
                        trigger={
                            <IconButton label={menuLabel} type="button">
                                <EllipsisVertical />
                            </IconButton>
                        }
                    >
                        {session === null ? null : (
                            <>
                                {onReattachSession === undefined ? null : (
                                    <MenuItem
                                        disabled={reattaching}
                                        icon={<RefreshCw />}
                                        onClick={() => {
                                            setReattachOpen(true);
                                        }}
                                    >
                                        Reattach
                                    </MenuItem>
                                )}
                                {onRenameSession === undefined ? null : (
                                    <MenuItem
                                        disabled={closing}
                                        icon={<Pencil />}
                                        onClick={() => {
                                            onRenameSession(session.id);
                                        }}
                                    >
                                        Rename
                                    </MenuItem>
                                )}
                                {onOpenTree === undefined ? null : (
                                    <MenuItem
                                        icon={<GitBranch />}
                                        onClick={() => {
                                            onOpenTree(session.id);
                                        }}
                                    >
                                        Tree
                                    </MenuItem>
                                )}
                                {onDetachSession === undefined ? null : (
                                    <>
                                        <MenuSeparator />
                                        <MenuItem
                                            icon={<Unplug />}
                                            onClick={() => {
                                                onDetachSession(session.id);
                                            }}
                                        >
                                            Detach
                                        </MenuItem>
                                    </>
                                )}
                                {showClosePanel ? <MenuSeparator /> : null}
                            </>
                        )}
                        {showClosePanel ? (
                            <MenuItem icon={<X />} onClick={onClosePanel}>
                                Close panel
                            </MenuItem>
                        ) : null}
                    </Menu>
                ) : null}
            </div>

            {session === null || onReattachSession === undefined ? null : (
                <AlertDialog
                    confirmDisabled={reattaching}
                    confirmLabel={reattaching ? "Reattaching..." : "Reattach"}
                    description="This detaches and reattaches the session runtime."
                    onConfirm={handleConfirmReattach}
                    onOpenChange={handleReattachOpenChange}
                    open={reattachOpen}
                    title="Reattach session?"
                />
            )}
        </>
    );

    if (showSidebarToggle) {
        return (
            <header className={styles.bar} data-focused={panelCount > 1 ? focused : undefined}>
                {content}
            </header>
        );
    }

    return (
        <div className={styles.bar} data-focused={panelCount > 1 ? focused : undefined}>
            {content}
        </div>
    );
}
