import type { SessionUiDialogRequest, SessionUiResponse } from "@pivia/protocol";

import {
    Button,
    Dialog,
    DialogActions,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Field,
    Form,
    Input,
    RadioGroup,
    RadioGroupItem,
} from "@components";
import { type ReactElement, type ReactNode, useRef, useState } from "react";

import { isImeComposition } from "@/shared/utils";

import { assertNever } from "../../store/transcript-helpers";
import styles from "./ExtensionUiDialog.module.css";

/** Props of the modal that renders one pending extension dialog. */
export interface ExtensionUiDialogProps {
    /** Sending failure to show without closing the dialog. */
    readonly error: null | string;
    /** Close the modal; the composer keeps the prompt button while the request stays pending. */
    readonly onMinimize: () => void;
    /**
     * Reply for the request, built inside the branch that owns the method.
     *
     * Each dialog branch constructs the payload its method expects, so a `confirmed` reply can
     * never answer a `select` and the panel only forwards the envelope.
     */
    readonly onReply: (reply: SessionUiResponse) => void;
    /** Whether the modal portal is open; defaults to `true`. */
    readonly open?: boolean | undefined;
    /** True after this client sent an answer or while the connection is not open. */
    readonly pending: boolean;
    /** Whole seconds left before the extension's own timeout, or `null` when it set none. */
    readonly remainingSeconds: null | number;
    /** Oldest pending dialog of this session. */
    readonly request: SessionUiDialogRequest;
}

interface DialogFormProps {
    readonly children?: ReactNode | undefined;
    readonly confirmDisabled?: boolean | undefined;
    readonly onCancel: () => void;
    readonly onMinimize: () => void;
    readonly onSubmit: () => void;
    readonly pending: boolean;
}

/**
 * Modal that renders one pending extension dialog.
 *
 * `select` uses a radio group with an explicit confirm action, `confirm` shows the message with
 * Confirm and Cancel, `input` uses a single-line field, and `editor` uses a multiline textarea
 * where Enter submits and Shift+Enter adds a line. Every branch builds the reply its method
 * expects, so the panel only forwards the envelope.
 *
 * Mount with `key={request.id}` so per-request draft state resets when the next dialog opens.
 */
export function ExtensionUiDialog({
    error,
    onMinimize,
    onReply,
    open = true,
    pending,
    remainingSeconds,
    request,
}: ExtensionUiDialogProps): ReactElement {
    const [selected, setSelected] = useState<null | string>(null);
    const [value, setValue] = useState("");
    const [text, setText] = useState(request.method === "editor" ? (request.prefill ?? "") : "");
    const inputRef = useRef<HTMLInputElement>(null);
    const editorRef = useRef<HTMLTextAreaElement>(null);
    const initialFocus = request.method === "input" ? inputRef : request.method === "editor" ? editorRef : undefined;

    const cancel = (): void => {
        onReply({ cancelled: true, id: request.id, type: "extension_ui_response" });
    };
    const countdown = remainingSeconds === null ? null : `Closes in ${String(remainingSeconds)}s.`;
    const description =
        request.method === "confirm"
            ? [request.message, countdown].filter((part) => part !== null).join(" ")
            : countdown;

    const renderBody = (): ReactElement => {
        switch (request.method) {
            case "confirm":
                return (
                    <DialogForm
                        onCancel={cancel}
                        onMinimize={onMinimize}
                        onSubmit={() => {
                            onReply({ confirmed: true, id: request.id, type: "extension_ui_response" });
                        }}
                        pending={pending}
                    />
                );
            case "editor":
                return (
                    <DialogForm
                        onCancel={cancel}
                        onMinimize={onMinimize}
                        onSubmit={() => {
                            onReply({ id: request.id, type: "extension_ui_response", value: text });
                        }}
                        pending={pending}
                    >
                        <textarea
                            aria-label="Editor content"
                            className={styles.editor}
                            disabled={pending}
                            onChange={(event) => {
                                setText(event.target.value);
                            }}
                            onKeyDown={(event) => {
                                if (pending || isImeComposition(event.nativeEvent)) {
                                    return;
                                }
                                if (event.key === "Enter" && !event.shiftKey) {
                                    event.preventDefault();
                                    onReply({ id: request.id, type: "extension_ui_response", value: text });
                                }
                            }}
                            ref={editorRef}
                            rows={6}
                            value={text}
                        />
                    </DialogForm>
                );
            case "input":
                return (
                    <DialogForm
                        onCancel={cancel}
                        onMinimize={onMinimize}
                        onSubmit={() => {
                            onReply({ id: request.id, type: "extension_ui_response", value });
                        }}
                        pending={pending}
                    >
                        <Field label="Your answer" name="extensionInput">
                            <Input
                                disabled={pending}
                                onChange={(event) => {
                                    setValue(event.target.value);
                                }}
                                placeholder={request.placeholder}
                                ref={inputRef}
                                value={value}
                            />
                        </Field>
                    </DialogForm>
                );
            case "select":
                return (
                    <DialogForm
                        confirmDisabled={selected === null}
                        onCancel={cancel}
                        onMinimize={onMinimize}
                        onSubmit={() => {
                            if (selected !== null) {
                                onReply({ id: request.id, type: "extension_ui_response", value: selected });
                            }
                        }}
                        pending={pending}
                    >
                        {request.options.length === 0 ? (
                            <p className={styles.note}>This extension provided no options.</p>
                        ) : (
                            <RadioGroup
                                ariaLabel={request.title}
                                disabled={pending}
                                onValueChange={setSelected}
                                value={selected}
                            >
                                {request.options.map((option, index) => (
                                    <RadioGroupItem key={`${String(index)}-${option}`} value={option}>
                                        {option}
                                    </RadioGroupItem>
                                ))}
                            </RadioGroup>
                        )}
                    </DialogForm>
                );
            default:
                return assertNever(request);
        }
    };

    return (
        <Dialog
            initialFocus={initialFocus}
            onOpenChange={(nextOpen) => {
                if (!nextOpen && !pending) {
                    cancel();
                }
            }}
            open={open}
        >
            <DialogHeader>
                <DialogTitle>{request.title}</DialogTitle>
                {description !== null && description !== "" ? (
                    <DialogDescription>{description}</DialogDescription>
                ) : null}
            </DialogHeader>
            {renderBody()}
            {error !== null ? (
                <p className={styles.error} role="alert">
                    {error}
                </p>
            ) : null}
        </Dialog>
    );
}

function DialogForm({
    children,
    confirmDisabled = false,
    onCancel,
    onMinimize,
    onSubmit,
    pending,
}: DialogFormProps): ReactElement {
    return (
        <Form onFormSubmit={onSubmit}>
            {children}
            <DialogActions>
                <Button disabled={pending} onClick={onCancel} type="button" variant="secondary">
                    Cancel
                </Button>
                <Button onClick={onMinimize} type="button" variant="secondary">
                    Hide
                </Button>
                <Button disabled={pending || confirmDisabled} type="submit">
                    Confirm
                </Button>
            </DialogActions>
        </Form>
    );
}
