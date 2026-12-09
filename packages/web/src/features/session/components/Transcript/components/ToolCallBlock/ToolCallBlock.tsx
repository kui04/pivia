import { CodeBlock, Icon, Image, ScrollArea, VisuallyHidden } from "@components";
import { Ban, Check, CircleDashed, type LucideIcon, X } from "lucide-react";
import { memo, type ReactElement, useMemo, useState } from "react";

import { useCopyFeedback } from "@/shared/hooks";
import { Formatter } from "@/shared/utils";

import type {
    TranscriptNestedCallsSummary,
    TranscriptNestedCallStatus,
    TranscriptToolCallStep,
    TranscriptToolPreview,
    TranscriptToolWarning,
} from "../../../../model";

import { useAutoScroll } from "../../useAutoScroll";
import { useDisclosure } from "../../useDisclosure";
import { useLiveDuration } from "../../useLiveDuration";
import { Disclosure } from "../Disclosure";
import { Notice } from "../Notice";
import { OutputScroller, OutputToolbar } from "../OutputCard";
import styles from "./ToolCallBlock.module.css";
import { toolDisplay } from "./toolDisplay";

/** Props of {@link ToolCallBlock}. */
export interface ToolCallBlockProps {
    readonly className?: string | undefined;
    readonly defaultOpen?: boolean | undefined;
    readonly defaultWrapped?: boolean | undefined;
    readonly onCopy?: ((text: string) => void) | undefined;
    readonly onOpenChange?: ((open: boolean) => void) | undefined;
    readonly open?: boolean | undefined;
    readonly step: TranscriptToolCallStep;
}

const NESTED_STATUS_META: Record<TranscriptNestedCallStatus, { readonly icon: LucideIcon; readonly label: string }> = {
    cancelled: { icon: Ban, label: "Cancelled" },
    error: { icon: X, label: "Failed" },
    ok: { icon: Check, label: "Succeeded" },
    running: { icon: CircleDashed, label: "Running" },
    unfinished: { icon: CircleDashed, label: "Unfinished" },
};

function renderNestedCallsSection(stepLabel: string, summary: TranscriptNestedCallsSummary): ReactElement {
    return (
        <div className={styles.nestedCalls}>
            {summary.calls.length > 0 ? (
                <ScrollArea
                    className={styles.nestedCallsScroll}
                    contentClassName={styles.nestedCallsContent}
                    label={`${stepLabel} nested calls`}
                    viewportClassName={styles.nestedCallsViewport}
                >
                    <ul className={styles.nestedCallList}>
                        {summary.calls.map((call, index) => {
                            const statusMeta = NESTED_STATUS_META[call.status];
                            const StatusIcon = statusMeta.icon;
                            const duration = call.durationMs !== null ? Formatter.duration(call.durationMs) : null;
                            const cost = call.cost !== null && call.cost > 0 ? Formatter.usdCost(call.cost) : null;
                            return (
                                <li className={styles.nestedCallItem} key={`${call.id}-${index}`}>
                                    <div className={styles.nestedCallRow}>
                                        <VisuallyHidden>{statusMeta.label}</VisuallyHidden>
                                        <Icon
                                            className={styles.nestedCallIcon}
                                            data-status={call.status}
                                            size="no-container"
                                        >
                                            <StatusIcon strokeWidth={1.75} />
                                        </Icon>
                                        <span className={styles.nestedCallName}>{call.name}</span>
                                        {call.args !== "" ? (
                                            <span className={styles.nestedCallArgs}>{call.args}</span>
                                        ) : null}
                                        {duration !== null ? (
                                            <span className={styles.nestedCallMeta}>{duration}</span>
                                        ) : null}
                                        {cost !== null ? <span className={styles.nestedCallMeta}>{cost}</span> : null}
                                    </div>
                                    {call.error !== null ? (
                                        <p className={styles.nestedCallError}>{call.error}</p>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
                </ScrollArea>
            ) : null}
            {summary.totalCost !== null || !summary.complete ? (
                <div className={styles.nestedCallsFooter}>
                    {summary.totalCost !== null ? (
                        <p className={styles.nestedCallsNote}>Model calls: {Formatter.usdCost(summary.totalCost)}</p>
                    ) : null}
                    {!summary.complete ? (
                        <p className={styles.nestedCallsNote}>Nested call log truncated or incomplete.</p>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

function renderPreviewCodeBlock(
    preview: Exclude<TranscriptToolPreview, { readonly kind: "none" }>,
    streaming: boolean,
    defaultWrap: boolean,
): ReactElement {
    const codeProps =
        preview.kind === "diff"
            ? { code: preview.diff, language: "diff" as const, lineNumbers: false, startLine: 1 }
            : {
                  code: preview.code,
                  language: preview.language,
                  lineNumbers: true,
                  startLine: preview.kind === "code" ? preview.startLine : 1,
              };

    return (
        <CodeBlock
            {...codeProps}
            defaultWrap={defaultWrap}
            scrollClassName={styles.previewScroll}
            streaming={streaming}
            viewportClassName={styles.previewViewport}
        />
    );
}

function renderWarningItem(warning: TranscriptToolWarning, index: number): ReactElement {
    switch (warning.kind) {
        case "fullOutput":
            return <Notice key={`fullOutput-${index}`}>Full output: {warning.path}</Notice>;
        case "notice":
            return <Notice key={`notice-${index}`}>{warning.message}</Notice>;
    }
}

/** Collapsible row and bounded output/preview card for one tool invocation (collapsed by default). */
function ToolCallBlockInner({
    className,
    defaultOpen = false,
    defaultWrapped = false,
    onCopy,
    onOpenChange,
    open: controlledOpen,
    step,
}: ToolCallBlockProps): ReactElement {
    const { onOpenChange: handleOpenChange, open } = useDisclosure({
        defaultOpen,
        onOpenChange,
        open: controlledOpen,
    });
    const [wrapped, setWrapped] = useState(defaultWrapped);
    const { copy, status: copyStatus } = useCopyFeedback(onCopy);

    const isRunning = step.status === "running";
    const isError = step.status === "error";
    const hasPreview = step.preview.kind !== "none";
    const hasOutput = step.output.length > 0;
    const hasArguments = Object.keys(step.arguments).length > 0;
    const showScriptOutputCard = step.preview.kind === "script" && (hasOutput || step.images.length > 0);
    const hasScrollableOutputCard = step.preview.kind === "none" || showScriptOutputCard;

    const { fadeBottom, fadeTop, viewportRef } = useAutoScroll({
        enabled: open && hasScrollableOutputCard,
        streaming: isRunning,
    });
    const liveDurationMs = useLiveDuration(step.timing, 1000);

    const { indicatorKind, label } = toolDisplay(step.toolKind, step.toolName);
    const indicatorStatus = isRunning ? "loading" : isError ? "error" : "done";
    const formattedArguments = useMemo(
        () => (open && !hasPreview && !hasOutput && hasArguments ? JSON.stringify(step.arguments, null, 2) : ""),
        [hasArguments, hasOutput, hasPreview, open, step.arguments],
    );
    const hasCopyable = hasOutput || (!hasPreview && (step.argumentsError !== null || hasArguments));
    const formattedDuration = liveDurationMs !== null ? Formatter.duration(liveDurationMs) : null;

    const buildCopyableText = (): string => {
        if (hasOutput) {
            return step.argumentsError !== null && !hasPreview ? `${step.argumentsError}\n${step.output}` : step.output;
        }
        if (step.argumentsError !== null) {
            return step.argumentsError;
        }
        return hasArguments ? JSON.stringify(step.arguments, null, 2) : "";
    };

    const handleCopy = () => {
        copy(buildCopyableText());
    };

    const imagesSection =
        step.images.length > 0 ? (
            <div className={styles.images}>
                {step.images.map((image, index) => (
                    <Image
                        alt={`${label} output image ${index + 1}`}
                        className={styles.image}
                        key={`${step.id}-image-${index}`}
                        src={`data:${image.mimeType};base64,${image.data}`}
                    />
                ))}
            </div>
        ) : null;

    const warningsSection =
        step.warnings.length > 0 ? (
            <div className={styles.notices}>
                {step.warnings.map((warning, index) => renderWarningItem(warning, index))}
            </div>
        ) : null;

    const nestedCallsSection = step.nestedCalls !== null ? renderNestedCallsSection(label, step.nestedCalls) : null;

    const renderOutputCard = (allowArgumentsFallback: boolean): ReactElement => {
        const showArguments = allowArgumentsFallback && step.images.length === 0 && step.argumentsError === null;
        const text = hasOutput ? step.output : showArguments ? formattedArguments : "";
        const placeholder = showArguments && !hasArguments ? (isRunning ? "Running..." : "No output") : undefined;

        return (
            <div
                className={styles.card}
                data-fade-bottom={fadeBottom ? "true" : undefined}
                data-fade-top={fadeTop ? "true" : undefined}
                data-status={step.status}
            >
                <div className={styles.toolbar}>
                    <OutputToolbar
                        copyDisabled={!hasCopyable}
                        copyStatus={copyStatus}
                        onCopy={handleCopy}
                        onToggleWrapped={() => setWrapped((prev) => !prev)}
                        wrapped={wrapped}
                    />
                </div>

                <OutputScroller
                    before={
                        allowArgumentsFallback && step.argumentsError !== null ? (
                            <p className={styles.errorNote}>{step.argumentsError}</p>
                        ) : undefined
                    }
                    fadeBottom={fadeBottom}
                    fadeTop={fadeTop}
                    label={`${label} output`}
                    overlayToolbar
                    placeholder={placeholder}
                    text={text}
                    viewportRef={viewportRef}
                    wrapped={wrapped}
                >
                    {imagesSection}
                </OutputScroller>

                {warningsSection}
            </div>
        );
    };

    const renderBodyContent = (preview: TranscriptToolPreview): ReactElement => {
        switch (preview.kind) {
            case "code":
            case "diff":
                return (
                    <div className={styles.previewStack}>
                        {step.argumentsError !== null ? (
                            <p className={styles.errorNote}>{step.argumentsError}</p>
                        ) : null}
                        {renderPreviewCodeBlock(preview, isRunning, defaultWrapped)}
                        {nestedCallsSection}
                        {warningsSection !== null ? (
                            <div className={styles.previewNotices}>{warningsSection}</div>
                        ) : null}
                        {imagesSection}
                    </div>
                );
            case "none":
                return nestedCallsSection !== null ? (
                    <div className={styles.previewStack}>
                        {nestedCallsSection}
                        {renderOutputCard(true)}
                    </div>
                ) : (
                    renderOutputCard(true)
                );
            case "script":
                return (
                    <div className={styles.previewStack}>
                        {step.argumentsError !== null ? (
                            <p className={styles.errorNote}>{step.argumentsError}</p>
                        ) : null}
                        {renderPreviewCodeBlock(preview, isRunning, defaultWrapped)}
                        {nestedCallsSection}
                        {showScriptOutputCard ? (
                            renderOutputCard(false)
                        ) : warningsSection !== null ? (
                            <div className={styles.previewNotices}>{warningsSection}</div>
                        ) : null}
                    </div>
                );
        }
    };

    return (
        <Disclosure
            className={className}
            indicator={{ kind: indicatorKind, status: indicatorStatus }}
            label={label}
            meta={formattedDuration ?? undefined}
            metaRunning={isRunning}
            onOpenChange={handleOpenChange}
            open={open}
            summary={step.summary}
            tone={isError ? "error" : "primary"}
        >
            <div className={styles.body}>
                <div aria-hidden="true" className={styles.rail} />
                {renderBodyContent(step.preview)}
            </div>
        </Disclosure>
    );
}

/** Memoized collapsible tool invocation block. */
export const ToolCallBlock = memo(ToolCallBlockInner);
