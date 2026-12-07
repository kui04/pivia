import type { SessionConfig, SessionSlashCommand, SessionState } from "@pivia/protocol";

import { IconButton, Popover, ScrollArea, Tabular, VisuallyHidden } from "@components";
import { ArrowUp, MessageCircleQuestion, Paperclip, Square } from "lucide-react";
import {
    type ClipboardEvent,
    type KeyboardEvent,
    memo,
    type ReactElement,
    type SubmitEvent,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";

import { Clipboard, cn, isImeComposition } from "@/shared/utils";

import type { SessionEditorTextCommand } from "../../store";

import { assertNever } from "../../store/transcript-helpers";
import {
    AttachmentStrip,
    CommandList,
    commandRows,
    formatAttachmentError,
    ModelPicker,
    parseComposerSubmission,
    readClipboardImages,
    readImageFiles,
    resolveSupportedThinkingLevels,
    slashName,
    ThinkingLevelPicker,
} from "./components";
import styles from "./Composer.module.css";
import {
    type AttachmentId,
    type ComposerCommandSender,
    type ComposerPanel,
    type ComposerRuntimePhase,
    type LocalSlashCommandName,
    type SlashCommandRow,
    type StagedImageAttachment,
    toComposerRuntimePhase,
} from "./types";

/** Pending extension dialog indicator blocking input until the user answers it. */
export interface ComposerExtensionPrompt {
    readonly count: number;
    readonly onOpen: () => void;
    readonly reason: string;
}

/** Notification emitted by {@link Composer} for validation hints, attachment errors, or command outcomes. */
export interface ComposerNotice {
    readonly message: string;
    readonly tone: "error" | "info" | "warning";
}

/** Props of {@link Composer}. */
export interface ComposerProps {
    /** Optional class name merged onto the outer composer card. */
    readonly className?: string | undefined;
    /** Session configuration providing available models and slash commands. */
    readonly config?: null | SessionConfig | undefined;
    /** Whether the active session WebSocket is open and ready to accept runtime commands. */
    readonly connected: boolean;
    /** Extension text that replaces the draft; the sequence keeps each command applied once. */
    readonly editorTextRequest?: null | SessionEditorTextCommand | undefined;
    /**
     * Pending extension dialogs of this session; blocks the composer and replaces the primary
     * send action with the prompt button while the runtime waits for an answer.
     */
    readonly extensionPrompt?: ComposerExtensionPrompt | undefined;
    /** Called with the applied sequence so the store can acknowledge and clear the command. */
    readonly onEditorTextApplied?: ((sequence: number) => void) | undefined;
    /** Notifies the user of validation hints, attachment errors, or command outcomes. */
    readonly onNotify?: ((notice: ComposerNotice) => void) | undefined;
    /** Command dispatcher wired to `useSessionActions().sendCommand`. */
    readonly onSendCommand: ComposerCommandSender;
    /** Session runtime state; `null` before initial snapshot hydration. */
    readonly state: null | SessionState;
}

const EMPTY_SLASH_COMMANDS: readonly SessionSlashCommand[] = [];

/**
 * Interactive session message composer card with staged image attachments, borderless model and
 * thinking pickers, local and server slash commands, and streaming steer/follow-up/abort controls.
 */
function ComposerInner({
    className,
    config,
    connected,
    editorTextRequest,
    extensionPrompt,
    onEditorTextApplied,
    onNotify,
    onSendCommand,
    state,
}: ComposerProps): ReactElement {
    const inputId = useId();
    const cardRef = useRef<HTMLFormElement | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const [value, setValue] = useState("");
    const [staged, setStaged] = useState<readonly StagedImageAttachment[]>([]);
    const [panel, setPanel] = useState<ComposerPanel>("none");
    const [dismissedSlash, setDismissedSlash] = useState(false);
    const [highlightedId, setHighlightedId] = useState<null | string>(null);
    const [pointedId, setPointedId] = useState<null | string>(null);
    const [appliedEditorTextSequence, setAppliedEditorTextSequence] = useState<null | number>(null);

    // An extension command replaces the draft once; the sequence makes a re-render a no-op.
    if (editorTextRequest === undefined || editorTextRequest === null) {
        if (appliedEditorTextSequence !== null) {
            setAppliedEditorTextSequence(null);
        }
    } else if (appliedEditorTextSequence !== editorTextRequest.sequence) {
        setAppliedEditorTextSequence(editorTextRequest.sequence);
        setValue(editorTextRequest.text);
    }

    useEffect(() => {
        if (
            editorTextRequest === undefined ||
            editorTextRequest === null ||
            appliedEditorTextSequence !== editorTextRequest.sequence
        ) {
            return;
        }
        textareaRef.current?.focus();
        onEditorTextApplied?.(editorTextRequest.sequence);
    }, [appliedEditorTextSequence, editorTextRequest, onEditorTextApplied]);

    const hasPendingExtension = extensionPrompt !== undefined && extensionPrompt.count > 0;
    const phase: ComposerRuntimePhase = hasPendingExtension
        ? { kind: "unavailable", reason: extensionPrompt.reason }
        : toComposerRuntimePhase(connected, state, connected ? "Connecting session..." : "Session unavailable.");
    const ready = phase.kind === "ready";
    const streaming = phase.kind === "ready" && phase.isStreaming;
    const [prevReady, setPrevReady] = useState(ready);
    if (prevReady !== ready) {
        setPrevReady(ready);
        if (!ready && panel !== "none") {
            setPanel("none");
        }
    }

    const models = useMemo(() => config?.models ?? [], [config?.models]);
    const currentModel = phase.kind === "ready" ? phase.model : null;
    const currentThinkingLevel = phase.kind === "ready" ? phase.thinkingLevel : null;
    const thinkingLevels = useMemo(
        () => resolveSupportedThinkingLevels(models, currentModel, currentThinkingLevel),
        [currentModel, currentThinkingLevel, models],
    );

    const slashCommands = config?.slashCommands ?? EMPTY_SLASH_COMMANDS;
    const remoteRows = useMemo<readonly SlashCommandRow[]>(
        () =>
            slashCommands.map((command) => ({
                description: command.description ?? null,
                id: `remote-${command.name}`,
                name: command.name,
            })),
        [slashCommands],
    );
    const remoteNames = useMemo(() => slashCommands.map((command) => command.name), [slashCommands]);

    const currentSlash = slashName(value);
    const commandListOpen =
        ready && currentSlash !== null && !/\s/.test(value.trimStart()) && !dismissedSlash && panel === "none";
    const rows = useMemo(
        () => (commandListOpen ? commandRows(currentSlash, remoteRows) : []),
        [commandListOpen, currentSlash, remoteRows],
    );
    const highlightedRow = rows.find((row) => row.id === highlightedId) ?? rows[0] ?? null;
    const litRow = rows.find((row) => row.id === pointedId) ?? highlightedRow;

    const notify = useCallback(
        (tone: "error" | "info" | "warning", message: string) => {
            onNotify?.({ message, tone });
        },
        [onNotify],
    );

    const appendStagedImages = useCallback(
        (result: Awaited<ReturnType<typeof readImageFiles>>) => {
            if (result.attachments.length > 0) {
                setStaged((prev) => [...prev, ...result.attachments]);
            }
            for (const error of result.errors) {
                notify("error", formatAttachmentError(error));
            }
        },
        [notify],
    );

    const restoreDraft = useCallback((restoreText: string, restoreImages: readonly StagedImageAttachment[]) => {
        setValue((current) => (current.length === 0 ? restoreText : current));
        if (restoreImages.length > 0) {
            setStaged((prev) => (prev.length === 0 ? restoreImages : prev));
        }
    }, []);

    const runLocalCommand = useCallback(
        (
            command: LocalSlashCommandName,
            args: string,
            restoreText: string,
            restoreImages: readonly StagedImageAttachment[],
        ) => {
            const restore = (message: string): void => {
                notify("error", message);
                restoreDraft(restoreText, restoreImages);
            };

            switch (command) {
                case "clear-queue": {
                    void onSendCommand({ type: "clear_queue" })
                        .then(() => {
                            notify("info", "Cleared queued messages.");
                        })
                        .catch((cause: unknown) => {
                            notify("error", cause instanceof Error ? cause.message : String(cause));
                        });
                    return;
                }
                case "compact": {
                    void onSendCommand(
                        args.length > 0 ? { customInstructions: args, type: "compact" } : { type: "compact" },
                    ).catch((cause: unknown) => {
                        restore(cause instanceof Error ? cause.message : String(cause));
                    });
                    return;
                }
                case "name": {
                    if (args.length === 0) {
                        notify("warning", "Type a name after /name.");
                        restoreDraft(restoreText, restoreImages);
                        return;
                    }
                    void onSendCommand({ name: args, type: "set_session_name" }).catch((cause: unknown) => {
                        restore(cause instanceof Error ? cause.message : String(cause));
                    });
                    return;
                }
                default:
                    assertNever(command);
            }
        },
        [notify, onSendCommand, restoreDraft],
    );

    const submit = useCallback(
        (withFollowUp: boolean) => {
            if (!ready) {
                return;
            }
            const behavior = streaming ? (withFollowUp ? "followUp" : "steer") : "prompt";
            const submission = parseComposerSubmission(
                value,
                staged.map((item) => item.image),
                behavior,
                remoteNames,
            );

            switch (submission.kind) {
                case "blocked_command":
                    setValue("");
                    setDismissedSlash(false);
                    notify("warning", submission.hint);
                    return;
                case "empty":
                    return;
                case "local_command": {
                    const restoreText = value;
                    const restoreImages = staged;
                    setValue("");
                    setStaged([]);
                    setDismissedSlash(false);
                    runLocalCommand(submission.command, submission.args, restoreText, restoreImages);
                    return;
                }
                case "prompt": {
                    const restoreText = value;
                    const restoreImages = staged;
                    setValue("");
                    setStaged([]);
                    setDismissedSlash(false);
                    void onSendCommand({
                        message: submission.message,
                        type: "prompt",
                        ...(submission.images.length > 0 ? { images: [...submission.images] } : {}),
                        ...(submission.behavior === "prompt" ? {} : { streamingBehavior: submission.behavior }),
                    }).catch((cause: unknown) => {
                        notify("error", cause instanceof Error ? cause.message : String(cause));
                        restoreDraft(restoreText, restoreImages);
                    });
                    return;
                }
                default:
                    assertNever(submission);
            }
        },
        [notify, onSendCommand, ready, remoteNames, restoreDraft, runLocalCommand, staged, streaming, value],
    );

    const chooseCommand = useCallback((row: SlashCommandRow) => {
        setDismissedSlash(false);
        setValue(`/${row.name} `);
        textareaRef.current?.focus();
    }, []);

    const moveCommandSelection = (step: number): void => {
        if (rows.length === 0) {
            return;
        }
        setPointedId(null);
        const currentIndex = rows.findIndex((row) => row.id === highlightedRow?.id);
        const nextIndex = (currentIndex + step + rows.length) % rows.length;
        setHighlightedId(rows[nextIndex]?.id ?? null);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
        if (isImeComposition(event.nativeEvent)) {
            return;
        }
        if (event.key === "Escape" && commandListOpen) {
            event.preventDefault();
            setDismissedSlash(true);
            return;
        }
        if (event.key === "Tab" && commandListOpen && litRow !== null) {
            event.preventDefault();
            chooseCommand(litRow);
            return;
        }
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (commandListOpen && !event.altKey && litRow !== null) {
                chooseCommand(litRow);
                return;
            }
            submit(event.altKey);
            return;
        }
        if (commandListOpen && event.key === "ArrowDown") {
            event.preventDefault();
            moveCommandSelection(1);
            return;
        }
        if (commandListOpen && event.key === "ArrowUp") {
            event.preventDefault();
            moveCommandSelection(-1);
        }
    };

    const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
        const transfer = event.clipboardData;
        if (!Clipboard.hasFiles(transfer)) {
            return;
        }
        event.preventDefault();
        void readClipboardImages(transfer)
            .then(appendStagedImages)
            .catch(() => {
                notify("error", "Could not read pasted image.");
            });
    };

    const handleAbort = (): void => {
        void onSendCommand({ type: "abort" }).catch((cause: unknown) => {
            notify("error", cause instanceof Error ? cause.message : String(cause));
        });
    };

    const hasDraft = value.trim().length > 0 || staged.length > 0;
    const canSend = ready && hasDraft;
    const showSendButton = !streaming || hasDraft;

    return (
        <Popover
            onOpenChange={(open, details) => {
                if (!open && details.reason !== "trigger-press") {
                    setDismissedSlash(true);
                }
            }}
            open={commandListOpen && highlightedRow !== null}
        >
            <form
                className={cn(styles.card, className)}
                onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                    event.preventDefault();
                    submit(false);
                }}
                ref={cardRef}
            >
                <AttachmentStrip
                    items={staged}
                    onRemove={(id: AttachmentId) => {
                        setStaged((prev) => prev.filter((item) => item.id !== id));
                    }}
                />
                <VisuallyHidden>
                    <label htmlFor={inputId}>Message</label>
                </VisuallyHidden>
                <ScrollArea
                    className={styles.inputScroll}
                    label="Message editor"
                    viewportClassName={styles.inputViewport}
                    viewportTabIndex={-1}
                >
                    <textarea
                        className={styles.textarea}
                        disabled={!ready}
                        enterKeyHint="send"
                        id={inputId}
                        onChange={(event) => {
                            setValue(event.target.value);
                            setDismissedSlash(false);
                            setHighlightedId(null);
                            setPointedId(null);
                        }}
                        onKeyDown={handleKeyDown}
                        onPaste={handlePaste}
                        placeholder={ready ? "Message Pi, or type / for commands" : phase.reason}
                        ref={textareaRef}
                        rows={2}
                        value={value}
                    />
                </ScrollArea>
                <input
                    accept="image/*"
                    aria-hidden="true"
                    className={styles.fileInput}
                    multiple
                    onChange={(event) => {
                        const selected = event.target.files;
                        if (selected !== null && selected.length > 0) {
                            void readImageFiles(Array.from(selected)).then(appendStagedImages);
                        }
                        event.target.value = "";
                    }}
                    ref={fileInputRef}
                    tabIndex={-1}
                    type="file"
                />
                <div className={styles.controls}>
                    <div className={styles.pickers}>
                        <ModelPicker
                            current={currentModel}
                            disabled={!ready}
                            models={models}
                            onError={(message) => {
                                notify("error", message);
                            }}
                            onOpenChange={(open) => {
                                setPanel((prev) => (open ? "model" : prev === "model" ? "none" : prev));
                            }}
                            onSendCommand={onSendCommand}
                            open={panel === "model"}
                        />
                        <ThinkingLevelPicker
                            current={currentThinkingLevel}
                            disabled={!ready}
                            levels={thinkingLevels}
                            onError={(message) => {
                                notify("error", message);
                            }}
                            onOpenChange={(open) => {
                                setPanel((prev) => (open ? "thinking" : prev === "thinking" ? "none" : prev));
                            }}
                            onSendCommand={onSendCommand}
                            open={panel === "thinking"}
                        />
                    </div>
                    <div className={styles.actions}>
                        <IconButton
                            className={styles.attachButton}
                            disabled={!ready}
                            label="Attach images"
                            onClick={() => {
                                fileInputRef.current?.click();
                            }}
                            radius="full"
                            type="button"
                        >
                            <Paperclip />
                        </IconButton>
                        {hasPendingExtension ? (
                            <span className={styles.extensionSlot} data-slot="extension-prompt-slot">
                                <IconButton
                                    className={styles.extensionButton}
                                    label={`Show extension prompt, ${String(extensionPrompt.count)} waiting`}
                                    onClick={() => {
                                        extensionPrompt.onOpen();
                                    }}
                                    radius="full"
                                    type="button"
                                >
                                    <MessageCircleQuestion />
                                </IconButton>
                                <span
                                    aria-hidden="true"
                                    className={styles.extensionBadge}
                                    data-slot="extension-prompt-badge"
                                >
                                    <Tabular>{extensionPrompt.count}</Tabular>
                                </span>
                            </span>
                        ) : showSendButton ? (
                            <IconButton
                                className={styles.sendButton}
                                disabled={!canSend}
                                label={streaming ? "Steer run" : "Send message"}
                                radius="full"
                                type="submit"
                            >
                                <ArrowUp />
                            </IconButton>
                        ) : null}
                        {!hasPendingExtension && streaming ? (
                            <IconButton
                                className={styles.stopButton}
                                label="Stop response"
                                onClick={handleAbort}
                                radius="full"
                                type="button"
                            >
                                <Square />
                            </IconButton>
                        ) : null}
                    </div>
                </div>
            </form>
            {litRow !== null && highlightedRow !== null ? (
                <CommandList
                    anchor={cardRef}
                    highlightedId={highlightedRow.id}
                    litId={litRow.id}
                    onChoose={chooseCommand}
                    onPoint={setPointedId}
                    rows={rows}
                />
            ) : null}
        </Popover>
    );
}

/**
 * Interactive session message composer card with staged image attachments, borderless model and
 * thinking pickers, local and server slash commands, and streaming steer/follow-up/abort controls.
 */
export const Composer = memo(ComposerInner);
