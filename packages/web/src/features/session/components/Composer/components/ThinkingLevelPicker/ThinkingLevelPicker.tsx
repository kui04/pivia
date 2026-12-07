import type { SessionThinkingLevel } from "@pivia/protocol";

import { Icon, ScrollArea } from "@components";
import { Brain, Check } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useId, useRef } from "react";

import type { ComposerCommandSender } from "../../types";

import { PickerOptionLabel, PickerPopover, PickerStatus, useListboxNavigation } from "../PickerMenu";
import pickerStyles from "../PickerMenu/PickerMenu.module.css";
import styles from "./ThinkingLevelPicker.module.css";

/** Props of {@link ThinkingLevelPicker}. */
export interface ThinkingLevelPickerProps {
    /** Active thinking level reported by live {@link SessionState}. */
    readonly current: null | SessionThinkingLevel;
    /** Disables opening or selecting when the session runtime is unavailable. */
    readonly disabled?: boolean | undefined;
    /** Thinking levels supported by the active model. */
    readonly levels: readonly SessionThinkingLevel[];
    /** Surface command errors to the caller's notification channel. */
    readonly onError: (message: string) => void;
    readonly onOpenChange: (open: boolean) => void;
    /** Command dispatcher used to apply the selected thinking level. */
    readonly onSendCommand: ComposerCommandSender;
    /** Controlled popover open state owned by `Composer` so pickers stay mutually exclusive. */
    readonly open: boolean;
}

/**
 * Borderless footer trigger and upward popover for switching the session thinking level.
 */
export function ThinkingLevelPicker({
    current,
    disabled = false,
    levels,
    onError,
    onOpenChange,
    onSendCommand,
    open,
}: ThinkingLevelPickerProps): ReactElement {
    const handleChoose = useCallback(
        (level: SessionThinkingLevel) => {
            onOpenChange(false);
            if (level === current) {
                return;
            }
            void onSendCommand({ level, type: "set_thinking_level" }).catch((cause: unknown) => {
                onError(cause instanceof Error ? cause.message : String(cause));
            });
        },
        [current, onError, onOpenChange, onSendCommand],
    );

    const thinkingLabel = current ?? "Thinking";
    const triggerDisabled = disabled || levels.length < 2;

    return (
        <PickerPopover
            dialogLabel="Thinking level picker"
            disabled={triggerDisabled}
            label={`Thinking level: ${thinkingLabel}`}
            onOpenChange={onOpenChange}
            open={open}
            pillClassName={styles.trigger}
            popupClassName={styles.popup}
            triggerChildren={
                <>
                    <Icon size="no-container">
                        <Brain />
                    </Icon>
                    <span className={pickerStyles.triggerLabel}>{thinkingLabel}</span>
                </>
            }
        >
            <LevelList current={current} levels={levels} onChoose={handleChoose} />
        </PickerPopover>
    );
}

function LevelList({
    current,
    levels,
    onChoose,
}: {
    readonly current: null | SessionThinkingLevel;
    readonly levels: readonly SessionThinkingLevel[];
    readonly onChoose: (level: SessionThinkingLevel) => void;
}): ReactElement {
    const listId = `${useId()}-levels`;
    const listRef = useRef<HTMLDivElement | null>(null);
    const { litIndex, move, setHovered } = useListboxNavigation({ itemCount: levels.length, listId });

    useEffect(() => {
        listRef.current?.focus({ preventScroll: true });
    }, []);

    if (levels.length === 0) {
        return <PickerStatus message="No thinking levels available." />;
    }

    return (
        <ScrollArea
            className={pickerStyles.scroll}
            contentClassName={pickerStyles.content}
            label="Thinking levels"
            viewportClassName={pickerStyles.viewport}
            viewportTabIndex={-1}
        >
            <div
                aria-activedescendant={litIndex < 0 ? undefined : `${listId}-${litIndex}`}
                aria-label="Choose thinking level"
                className={pickerStyles.listbox}
                id={listId}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                        event.preventDefault();
                        move(1);
                    } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        move(-1);
                    } else if (event.key === "Enter") {
                        const picked = litIndex < 0 ? current : levels[litIndex];
                        if (picked !== null && picked !== undefined) {
                            event.preventDefault();
                            onChoose(picked);
                        }
                    }
                }}
                onMouseLeave={() => {
                    setHovered(null);
                }}
                ref={listRef}
                role="listbox"
                tabIndex={0}
            >
                {levels.map((level, index) => (
                    // Focus stays on the listbox container, which drives the highlight with the arrow keys.
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                    <div
                        aria-selected={index === litIndex}
                        className={pickerStyles.option}
                        data-lit={index === litIndex}
                        id={`${listId}-${index}`}
                        key={level}
                        onClick={() => {
                            onChoose(level);
                        }}
                        onMouseMove={() => {
                            setHovered(index);
                        }}
                        role="option"
                        tabIndex={-1}
                    >
                        <PickerOptionLabel>{level}</PickerOptionLabel>
                        {level === current ? (
                            <Icon className={pickerStyles.checkIcon} size="no-container">
                                <Check />
                            </Icon>
                        ) : null}
                    </div>
                ))}
            </div>
        </ScrollArea>
    );
}
