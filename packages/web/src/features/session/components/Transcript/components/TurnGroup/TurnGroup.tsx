import { Icon, LoadingIndicator, Markdown } from "@components";
import { AlertTriangle, Ban, CircleAlert, type LucideIcon } from "lucide-react";
import { Fragment, memo, type ReactElement } from "react";

import { cn, Formatter } from "@/shared/utils";

import type { TranscriptStep, TranscriptTurnItem, TranscriptTurnOutcome } from "../../../../store";

import { WORKING_LABEL } from "../../useActivityLabel";
import { useDisclosure } from "../../useDisclosure";
import { useLiveDuration } from "../../useLiveDuration";
import { Disclosure } from "../Disclosure";
import { Notice } from "../Notice";
import { RailScrollArea } from "../RailScrollArea";
import { ThinkingBlock } from "../ThinkingBlock";
import { ToolCallBlock } from "../ToolCallBlock";
import { WorkingIndicator } from "../WorkingIndicator";
import styles from "./TurnGroup.module.css";

/** Props of {@link TurnGroup}. */
export interface TurnGroupProps {
    readonly activityLabel?: string | undefined;
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly onOpenLink?: ((href: string) => void) | undefined;
    readonly open?: boolean | undefined;
    readonly turn: TranscriptTurnItem;
}

interface TurnFooterNotice {
    readonly announce: boolean;
    readonly icon: LucideIcon;
    readonly key: string;
    readonly text: string;
    readonly tone: "error" | "muted" | "warning";
}

function formatHeaderLabel(streaming: boolean, durationMs: null | number): string {
    if (streaming) {
        return durationMs === null ? WORKING_LABEL : `Working for ${Formatter.duration(durationMs)}`;
    }
    return durationMs !== null ? `Worked for ${Formatter.duration(durationMs)}` : "Worked";
}

function outcomeNotice(outcome: TranscriptTurnOutcome): null | TurnFooterNotice {
    switch (outcome.kind) {
        case "aborted":
            return {
                announce: true,
                icon: Ban,
                key: "aborted",
                text: outcome.message,
                tone: "muted",
            };
        case "completed":
        case "deferred":
        case "open":
            return null;
        case "error":
            return {
                announce: true,
                icon: CircleAlert,
                key: "error",
                text: outcome.message,
                tone: "error",
            };
        case "truncated":
            return {
                announce: false,
                icon: AlertTriangle,
                key: "truncated",
                text: "Response was truncated before completion.",
                tone: "warning",
            };
    }
}

function renderStep(
    step: TranscriptStep,
    onOpenLink: ((href: string) => void) | undefined,
    standalone: boolean,
): null | ReactElement {
    switch (step.kind) {
        case "reply":
            if (standalone) {
                if (step.text.trim().length === 0) {
                    return null;
                }
                return (
                    <div className={styles.finalReply}>
                        <Markdown
                            className={styles.markdown}
                            content={step.text}
                            onOpenLink={onOpenLink}
                            streaming={step.streaming}
                        />
                    </div>
                );
            }
            return (
                <div className={styles.replyStep} data-slot="transcript-reply-step">
                    <div aria-hidden="true" className={styles.replyTrack}>
                        <Icon className={styles.icon} size="no-container">
                            <LoadingIndicator
                                className={styles.glyph}
                                kind="assistant"
                                size={16}
                                status={step.streaming ? "loading" : "done"}
                            />
                        </Icon>
                        <div className={styles.rail} />
                    </div>
                    <div className={styles.replyBody}>
                        <Markdown
                            className={styles.markdown}
                            content={step.text}
                            onOpenLink={onOpenLink}
                            streaming={step.streaming}
                        />
                    </div>
                </div>
            );
        case "thinking":
            return <ThinkingBlock onOpenLink={onOpenLink} step={step} />;
        case "toolCall":
            return <ToolCallBlock step={step} />;
    }
}

/**
 * Primary turn container grouping reasoning blocks, tool invocations, and intermediate replies
 * behind an expandable `Worked for Xs` disclosure (expanded by default).
 */
function TurnGroupInner({
    activityLabel,
    className,
    defaultOpen = true,
    onOpenChange,
    onOpenLink,
    open: controlledOpen,
    turn,
}: TurnGroupProps): ReactElement {
    const { onOpenChange: handleOpenChange, open } = useDisclosure({
        defaultOpen,
        onOpenChange,
        open: controlledOpen,
    });
    const liveDurationMs = useLiveDuration(turn.timing, 1000);

    const headerLabel = formatHeaderLabel(turn.streaming, liveDurationMs);
    const footerNotices: TurnFooterNotice[] = [];
    if (!turn.streaming) {
        const outcomeRow = outcomeNotice(turn.outcome);
        if (outcomeRow !== null) {
            footerNotices.push(outcomeRow);
        }
        if (turn.diagnosticsNotice !== undefined) {
            footerNotices.push({
                announce: false,
                icon: AlertTriangle,
                key: "diagnostics",
                text: turn.diagnosticsNotice,
                tone: "warning",
            });
        }
    }
    const singleStep = turn.steps.length === 1 ? turn.steps[0] : undefined;
    const hasGroup = turn.steps.length > 1;
    const finalReply = turn.finalReply !== null && turn.finalReply.trim().length > 0 ? turn.finalReply : null;

    const groupIndicatorStatus = turn.streaming ? "loading" : turn.outcome.kind === "error" ? "error" : "done";

    return (
        <div className={cn(styles.root, className)}>
            {singleStep !== undefined ? renderStep(singleStep, onOpenLink, true) : null}

            {hasGroup ? (
                <Disclosure
                    indicator={{ kind: "group", status: groupIndicatorStatus }}
                    label={headerLabel}
                    onOpenChange={handleOpenChange}
                    open={open}
                >
                    <RailScrollArea
                        enabled={open}
                        indent="trigger"
                        label="Turn steps"
                        maxHeight="lg"
                        streaming={turn.streaming}
                    >
                        <div className={styles.timeline}>
                            {turn.steps.map((step) => (
                                <Fragment key={step.id}>{renderStep(step, onOpenLink, false)}</Fragment>
                            ))}
                        </div>
                    </RailScrollArea>
                </Disclosure>
            ) : null}

            {finalReply !== null ? (
                <div className={styles.finalReply}>
                    <Markdown
                        className={styles.markdown}
                        content={finalReply}
                        onOpenLink={onOpenLink}
                        streaming={turn.streaming}
                    />
                </div>
            ) : null}

            {footerNotices.map((notice) => (
                <Notice
                    className={styles.footerNotice}
                    icon={notice.icon}
                    key={notice.key}
                    live={notice.announce ? "alert" : "status"}
                    tone={notice.tone === "error" ? "error" : "status"}
                    warningIcon={notice.tone === "warning"}
                >
                    {notice.text}
                </Notice>
            ))}

            {turn.streaming ? <WorkingIndicator label={activityLabel ?? WORKING_LABEL} /> : null}
        </div>
    );
}

/** Memoized turn group container. */
export const TurnGroup = memo(TurnGroupInner);
