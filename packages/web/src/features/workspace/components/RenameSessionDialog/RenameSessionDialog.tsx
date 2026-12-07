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
} from "@components";
import {
    type KeyboardEvent,
    type ReactElement,
    type SubmitEvent,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";

import { isImeComposition } from "@/shared/utils";

/** Props for {@link RenameSessionDialog}. */
export interface RenameSessionDialogProps {
    readonly initialName: string;
    readonly onOpenChange: (open: boolean) => void;
    readonly onSubmit: (name: string) => Promise<void> | void;
    readonly open: boolean;
}

interface RenameSessionBodyProps {
    readonly initialName: string;
    readonly onBusyChange: (busy: boolean) => void;
    readonly onRequestClose: () => void;
    readonly onSubmit: (name: string) => Promise<void> | void;
}

type RenameSubmission =
    { readonly kind: "failed"; readonly message: string } | { readonly kind: "idle" } | { readonly kind: "submitting" };

/**
 * Modal dialog for updating a session's display name (`set_session_name`).
 */
export function RenameSessionDialog({
    initialName,
    onOpenChange,
    onSubmit,
    open,
}: RenameSessionDialogProps): ReactElement {
    const busyRef = useRef(false);

    const handleBusyChange = useCallback((busy: boolean): void => {
        busyRef.current = busy;
    }, []);

    const handleOpenChange = useCallback(
        (nextOpen: boolean): void => {
            if (!nextOpen && busyRef.current) {
                return;
            }
            onOpenChange(nextOpen);
        },
        [onOpenChange],
    );

    const closeModal = useCallback((): void => {
        busyRef.current = false;
        onOpenChange(false);
    }, [onOpenChange]);

    return (
        <Dialog onOpenChange={handleOpenChange} open={open}>
            <DialogHeader>
                <DialogTitle>Rename session</DialogTitle>
                <DialogDescription>Set the display title shown in the sidebar and panel header.</DialogDescription>
            </DialogHeader>
            {open ? (
                <RenameSessionBody
                    initialName={initialName}
                    onBusyChange={handleBusyChange}
                    onRequestClose={closeModal}
                    onSubmit={onSubmit}
                />
            ) : null}
        </Dialog>
    );
}

/** Mounted only while open so each session rename starts with fresh input and error state. */
function RenameSessionBody({
    initialName,
    onBusyChange,
    onRequestClose,
    onSubmit,
}: RenameSessionBodyProps): ReactElement {
    const [name, setName] = useState(initialName);
    const [submission, setSubmission] = useState<RenameSubmission>({ kind: "idle" });
    const inputRef = useRef<HTMLInputElement>(null);
    const submitting = submission.kind === "submitting";

    useEffect(() => {
        onBusyChange(submitting);
    }, [onBusyChange, submitting]);

    useEffect(() => {
        if (submission.kind === "failed") {
            inputRef.current?.focus();
        }
    }, [submission]);

    const handleSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (submitting) {
            return;
        }
        const trimmed = name.trim();
        if (trimmed === "") {
            setSubmission({ kind: "failed", message: "Session name cannot be empty." });
            return;
        }
        setSubmission({ kind: "submitting" });
        void Promise.resolve(onSubmit(trimmed))
            .then(() => {
                setSubmission({ kind: "idle" });
                onRequestClose();
            })
            .catch((error: unknown) => {
                setSubmission({
                    kind: "failed",
                    message: error instanceof Error ? error.message : String(error),
                });
            });
    };

    const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (!isImeComposition(event.nativeEvent)) {
            return;
        }
        if (event.key === "Escape") {
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
        } else if (event.key === "Enter") {
            event.preventDefault();
        }
    };

    return (
        <Form aria-busy={submitting || undefined} onSubmit={handleSubmit}>
            <Field
                error={submission.kind === "failed" ? submission.message : undefined}
                label="Session name"
                name="sessionName"
            >
                <Input
                    autoComplete="off"
                    disabled={submitting}
                    enterKeyHint="done"
                    onChange={(event) => {
                        setName(event.currentTarget.value);
                        if (submission.kind === "failed") {
                            setSubmission({ kind: "idle" });
                        }
                    }}
                    onKeyDown={handleInputKeyDown}
                    placeholder="Session name"
                    ref={inputRef}
                    value={name}
                />
            </Field>
            <DialogActions>
                <Button disabled={submitting} onClick={onRequestClose} type="button" variant="secondary">
                    Cancel
                </Button>
                <Button disabled={submitting} type="submit">
                    {submitting ? "Saving…" : "Save"}
                </Button>
            </DialogActions>
        </Form>
    );
}
