import type { DirectoryListResponse } from "@pivia/protocol";

import {
    Breadcrumb,
    BreadcrumbEllipsis,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
    Button,
    Dialog,
    DialogActions,
    DialogHeader,
    DialogTitle,
    Drawer,
    Field,
    Form,
    Icon,
    IconButton,
    Input,
    LoadingIndicator,
    Menu,
    MenuItem,
    ScrollArea,
} from "@components";
import { ChevronRight, CornerLeftUp, Folder, X } from "lucide-react";
import {
    Fragment,
    type KeyboardEvent,
    type ReactElement,
    type SubmitEvent,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";

import { isImeComposition } from "@/shared/utils";
import { createLatestWins, type LatestWins } from "@/shared/utils/latest-wins";

import styles from "./CreateSessionDialog.module.css";

/** Props for {@link CreateSessionDialog}. */
export interface CreateSessionDialogProps {
    /** Optional initial directory seeded when the dialog opens (defaults to server starting directory). */
    readonly defaultCwd?: string | undefined;
    readonly narrow: boolean;
    readonly onCreate: (cwd: string) => Promise<void>;
    readonly onListDirectories: CreateSessionListDirectories;
    readonly onOpenChange: (open: boolean) => void;
    readonly open: boolean;
}

/** Directory fetch callback supporting signal cancellation. */
export type CreateSessionListDirectories = (
    path?: string,
    options?: { readonly signal?: AbortSignal | undefined },
) => Promise<DirectoryListResponse>;

/** Directory picker state inside the new-session modal. */
type BrowsePhase =
    | { readonly kind: "error"; readonly message: string; readonly path: string | undefined }
    | { readonly kind: "loaded"; readonly listing: DirectoryListResponse }
    | { readonly kind: "loading"; readonly path: string | undefined };

interface CreateSessionBodyProps {
    readonly defaultCwd?: string | undefined;
    readonly narrow: boolean;
    readonly onBusyChange: (busy: boolean) => void;
    readonly onCreate: (cwd: string) => Promise<void>;
    readonly onListDirectories: CreateSessionListDirectories;
    readonly onRequestClose: () => void;
}

/** Submission state machine preventing duplicate requests and mid-flight dismissal. */
type CreateSessionSubmission =
    | { readonly cwd: string; readonly kind: "submitting" }
    | { readonly kind: "failed"; readonly message: string }
    | { readonly kind: "idle" };

interface DirectoryBreadcrumbProps {
    readonly disabled: boolean;
    readonly onNavigate: (path: string) => void;
    readonly segments: readonly PathSegment[];
}

interface PathSegment {
    readonly label: string;
    readonly path: string;
}

/**
 * Responsive new-session modal: centered {@link Dialog} on desktop and bottom-sheet {@link Drawer} on
 * narrow viewports, pairing a working-directory field with a bordered breadcrumb directory browser.
 */
export function CreateSessionDialog({
    defaultCwd,
    narrow,
    onCreate,
    onListDirectories,
    onOpenChange,
    open,
}: CreateSessionDialogProps): ReactElement {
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

    const body = open ? (
        <CreateSessionBody
            defaultCwd={defaultCwd}
            narrow={narrow}
            onBusyChange={handleBusyChange}
            onCreate={onCreate}
            onListDirectories={onListDirectories}
            onRequestClose={closeModal}
        />
    ) : null;

    if (narrow) {
        return (
            <Drawer
                className={styles.sheet}
                label="New session"
                onOpenChange={handleOpenChange}
                open={open}
                side="bottom"
            >
                {/* Keep the static header outside CreateSessionBody so exit animations never flash a blank sheet. */}
                <div className={styles.sheetHeader}>
                    <div aria-hidden="true" className={styles.grabber} />
                    <h2 className={styles.sheetTitle}>New session</h2>
                </div>
                {body}
            </Drawer>
        );
    }

    return (
        <Dialog className={styles.dialog} onOpenChange={handleOpenChange} open={open}>
            <DialogHeader className={styles.dialogHeader}>
                <DialogTitle>New session</DialogTitle>
            </DialogHeader>
            {body}
        </Dialog>
    );
}

/**
 * Mounted only while the modal is open so each opening seeds `cwd` and browses one initial server
 * directory without subsequent catalog updates clobbering the user's pick.
 */
function CreateSessionBody({
    defaultCwd = "",
    narrow,
    onBusyChange,
    onCreate,
    onListDirectories,
    onRequestClose,
}: CreateSessionBodyProps): ReactElement {
    const initialCwd = defaultCwd.trim();
    const [cwd, setCwd] = useState(initialCwd);
    const initialCwdRef = useRef(initialCwd);
    const [submission, setSubmission] = useState<CreateSessionSubmission>({ kind: "idle" });
    const [browse, setBrowse] = useState<BrowsePhase>(() => ({
        kind: "loading",
        path: initialCwd === "" ? undefined : initialCwd,
    }));
    const [lastListing, setLastListing] = useState<DirectoryListResponse | null>(null);

    const inputRef = useRef<HTMLInputElement>(null);
    const viewportRef = useRef<HTMLDivElement>(null);
    const rowListRef = useRef<HTMLDivElement>(null);
    const listDirectoriesRef = useRef(onListDirectories);
    const restoreFocusAfterBrowseRef = useRef(false);
    const [latestList] = useState(createLatestWins);
    const userEditedRef = useRef(false);
    const submitting = submission.kind === "submitting";

    useEffect(() => {
        listDirectoriesRef.current = onListDirectories;
    }, [onListDirectories]);

    useEffect(() => {
        onBusyChange(submitting);
    }, [onBusyChange, submitting]);

    const requestDirectory = (targetPath: string | undefined): void => {
        runDirectoryFetch(
            listDirectoriesRef.current,
            latestList,
            targetPath,
            (listing) => {
                setLastListing(listing);
                setBrowse({ kind: "loaded", listing });
            },
            (message) => {
                setBrowse({
                    kind: "error",
                    message,
                    path: targetPath,
                });
            },
        );
    };

    useEffect(() => {
        const startPath = initialCwdRef.current === "" ? undefined : initialCwdRef.current;
        runDirectoryFetch(
            listDirectoriesRef.current,
            latestList,
            startPath,
            (listing) => {
                setLastListing(listing);
                setBrowse({ kind: "loaded", listing });
                if (!userEditedRef.current) {
                    setCwd((current) => (current.trim() === "" ? listing.path : current));
                }
            },
            (message) => {
                setBrowse({
                    kind: "error",
                    message,
                    path: startPath,
                });
            },
        );
        return () => {
            latestList.cancel();
        };
    }, [latestList]);

    useEffect(() => {
        if (!restoreFocusAfterBrowseRef.current || browse.kind === "loading") {
            return;
        }
        restoreFocusAfterBrowseRef.current = false;
        const firstRowButton = rowListRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
        if (firstRowButton !== undefined && firstRowButton !== null) {
            firstRowButton.focus();
            return;
        }
        inputRef.current?.focus();
    }, [browse]);

    useEffect(() => {
        if (submission.kind === "failed") {
            inputRef.current?.focus();
        }
    }, [submission]);

    const submitPath = async (targetPath: string): Promise<void> => {
        setSubmission({ cwd: targetPath, kind: "submitting" });
        try {
            await onCreate(targetPath);
            setSubmission({ kind: "idle" });
            onRequestClose();
        } catch (error) {
            setSubmission({
                kind: "failed",
                message: formatError(error),
            });
        }
    };

    const handleSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (submitting) {
            return;
        }
        const trimmed = cwd.trim();
        if (trimmed === "") {
            setSubmission({ kind: "failed", message: "Enter a working directory path." });
            return;
        }
        void submitPath(trimmed);
    };

    const browseInto = (nextPath: string): void => {
        userEditedRef.current = true;
        restoreFocusAfterBrowseRef.current = true;
        setCwd(nextPath);
        if (submission.kind === "failed") {
            setSubmission({ kind: "idle" });
        }
        setBrowse({ kind: "loading", path: nextPath });
        if (viewportRef.current !== null) {
            viewportRef.current.scrollTop = 0;
        }
        requestDirectory(nextPath);
    };

    const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (!isImeComposition(event.nativeEvent)) {
            return;
        }
        // Let the active IME dismiss its candidate bar or confirm text without closing or submitting the modal.
        if (event.key === "Escape") {
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
        } else if (event.key === "Enter") {
            event.preventDefault();
        }
    };

    const activeListing = browse.kind === "loaded" ? browse.listing : browse.kind === "loading" ? lastListing : null;
    const isRefreshing = browse.kind === "loading" && lastListing !== null;
    const headerPath = browse.kind === "loaded" ? browse.listing.path : (lastListing?.path ?? browse.path);
    const segments = splitPathSegments(headerPath ?? "");
    const actionClassName = narrow ? styles.sheetAction : styles.dialogAction;

    const actionButtons = (
        <>
            <Button
                className={actionClassName}
                disabled={submitting}
                onClick={onRequestClose}
                type="button"
                variant="secondary"
            >
                Cancel
            </Button>
            <Button className={actionClassName} disabled={submitting} type="submit">
                {submitting ? "Creating…" : "Create session"}
            </Button>
        </>
    );

    return (
        <Form aria-busy={submitting || undefined} className={styles.form} onSubmit={handleSubmit}>
            <div className={styles.inputBand}>
                <Field
                    error={submission.kind === "failed" ? submission.message : undefined}
                    label="Working directory"
                    name="cwd"
                >
                    <div className={styles.inputShell}>
                        <Icon className={styles.inputIcon} size="no-container">
                            <Folder />
                        </Icon>
                        <Input
                            autoCapitalize="none"
                            autoComplete="off"
                            autoCorrect="off"
                            className={styles.pathInput}
                            disabled={submitting}
                            enterKeyHint="go"
                            onChange={(event) => {
                                userEditedRef.current = true;
                                setCwd(event.currentTarget.value);
                                if (submission.kind === "failed") {
                                    setSubmission({ kind: "idle" });
                                }
                            }}
                            onKeyDown={handleInputKeyDown}
                            placeholder="/path/to/project"
                            ref={inputRef}
                            spellCheck={false}
                            value={cwd}
                        />
                        {cwd !== "" ? (
                            <IconButton
                                className={styles.clearButton}
                                disabled={submitting}
                                label="Clear path"
                                onClick={() => {
                                    userEditedRef.current = true;
                                    setCwd("");
                                    if (submission.kind === "failed") {
                                        setSubmission({ kind: "idle" });
                                    }
                                    inputRef.current?.focus();
                                }}
                                radius="small"
                                size="sm"
                                type="button"
                            >
                                <X />
                            </IconButton>
                        ) : null}
                    </div>
                </Field>
            </div>

            <div className={styles.browserBand}>
                <div className={styles.browserCard}>
                    <div className={styles.browserHeader}>
                        <div className={styles.breadcrumbSlot}>
                            {segments.length === 0 ? (
                                <Breadcrumb aria-label="Directory path">
                                    <BreadcrumbList>
                                        <BreadcrumbItem>
                                            <BreadcrumbPage>Browse server</BreadcrumbPage>
                                        </BreadcrumbItem>
                                    </BreadcrumbList>
                                </Breadcrumb>
                            ) : (
                                <DirectoryBreadcrumb
                                    disabled={submitting || isRefreshing}
                                    onNavigate={browseInto}
                                    segments={segments}
                                />
                            )}
                        </div>
                        {isRefreshing ? <LoadingIndicator kind="ls" label="Loading directories" size={16} /> : null}
                    </div>

                    <div className={styles.directoryArea}>
                        <ScrollArea
                            className={styles.directoryScroll}
                            contentClassName={styles.directoryContent}
                            label="Directories on server"
                            viewportClassName={styles.directoryViewport}
                            viewportRef={viewportRef}
                        >
                            {browse.kind === "error" ? (
                                <div className={styles.browserErrorRow} role="status">
                                    <p className={styles.browserError}>{browse.message}</p>
                                    <div className={styles.browserErrorActions}>
                                        {lastListing !== null ? (
                                            <Button
                                                disabled={submitting}
                                                onClick={() => {
                                                    restoreFocusAfterBrowseRef.current = true;
                                                    setBrowse({ kind: "loaded", listing: lastListing });
                                                    setCwd(lastListing.path);
                                                }}
                                                type="button"
                                                variant="secondary"
                                            >
                                                Back
                                            </Button>
                                        ) : null}
                                        <Button
                                            disabled={submitting}
                                            onClick={() => {
                                                restoreFocusAfterBrowseRef.current = true;
                                                setBrowse({ kind: "loading", path: browse.path });
                                                requestDirectory(browse.path);
                                            }}
                                            type="button"
                                            variant="secondary"
                                        >
                                            Retry
                                        </Button>
                                    </div>
                                </div>
                            ) : activeListing === null ? (
                                <p className={styles.browserStatus} role="status">
                                    Loading directories…
                                </p>
                            ) : (
                                <div
                                    className={styles.rowList}
                                    data-loading={isRefreshing ? "true" : undefined}
                                    inert={isRefreshing || undefined}
                                    ref={rowListRef}
                                >
                                    {activeListing.parent !== null ? (
                                        <button
                                            className={styles.rowButton}
                                            disabled={submitting || isRefreshing}
                                            onClick={() => {
                                                if (activeListing.parent !== null) {
                                                    browseInto(activeListing.parent);
                                                }
                                            }}
                                            title="Go to parent directory"
                                            type="button"
                                        >
                                            <Icon className={styles.rowIcon} size="no-container">
                                                <CornerLeftUp />
                                            </Icon>
                                            <span className={styles.rowLabel}>..</span>
                                        </button>
                                    ) : null}
                                    {activeListing.directories.map((entry) => {
                                        const childPath = joinDirectoryPath(activeListing.path, entry);
                                        return (
                                            <button
                                                className={styles.rowButton}
                                                disabled={submitting || isRefreshing}
                                                key={entry}
                                                onClick={() => {
                                                    browseInto(childPath);
                                                }}
                                                type="button"
                                            >
                                                <Icon className={styles.rowIcon} size="no-container">
                                                    <Folder />
                                                </Icon>
                                                <span className={styles.rowLabel}>{entry}</span>
                                                <Icon className={styles.rowChevron} size="sm">
                                                    <ChevronRight />
                                                </Icon>
                                            </button>
                                        );
                                    })}
                                    {activeListing.directories.length === 0 ? (
                                        <p className={styles.browserEmpty}>No subdirectories</p>
                                    ) : null}
                                    {activeListing.truncated ? (
                                        <p className={styles.browserStatus}>
                                            List truncated — enter a deeper path to narrow.
                                        </p>
                                    ) : null}
                                </div>
                            )}
                        </ScrollArea>
                    </div>
                </div>
            </div>

            {narrow ? (
                <div className={styles.footer}>{actionButtons}</div>
            ) : (
                <DialogActions className={styles.footer}>{actionButtons}</DialogActions>
            )}
        </Form>
    );
}

function DirectoryBreadcrumb({ disabled, onNavigate, segments }: DirectoryBreadcrumbProps): null | ReactElement {
    const first = segments[0];
    const last = segments.at(-1);
    if (first === undefined || last === undefined) {
        return null;
    }

    if (segments.length <= 3) {
        return (
            <Breadcrumb aria-label="Directory path">
                <BreadcrumbList>
                    {segments.map((segment, index) => {
                        const isLast = index === segments.length - 1;
                        return (
                            <Fragment key={segment.path}>
                                {index > 0 ? <BreadcrumbSeparator>/</BreadcrumbSeparator> : null}
                                <BreadcrumbItem>
                                    {isLast ? (
                                        <BreadcrumbPage>{segment.label}</BreadcrumbPage>
                                    ) : (
                                        <BreadcrumbLink
                                            className={styles.breadcrumbLink}
                                            render={
                                                <button
                                                    disabled={disabled}
                                                    onClick={() => {
                                                        onNavigate(segment.path);
                                                    }}
                                                    type="button"
                                                />
                                            }
                                        >
                                            {segment.label}
                                        </BreadcrumbLink>
                                    )}
                                </BreadcrumbItem>
                            </Fragment>
                        );
                    })}
                </BreadcrumbList>
            </Breadcrumb>
        );
    }

    const keepLeadingRoot = first.label !== "/";
    const collapsed = keepLeadingRoot ? segments.slice(1, -2) : segments.slice(0, -2);
    const parent = segments.at(-2);

    return (
        <Breadcrumb aria-label="Directory path">
            <BreadcrumbList>
                {keepLeadingRoot ? (
                    <>
                        <BreadcrumbItem>
                            <BreadcrumbLink
                                className={styles.breadcrumbLink}
                                render={
                                    <button
                                        disabled={disabled}
                                        onClick={() => {
                                            onNavigate(first.path);
                                        }}
                                        type="button"
                                    />
                                }
                            >
                                {first.label}
                            </BreadcrumbLink>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator>/</BreadcrumbSeparator>
                    </>
                ) : null}
                <BreadcrumbItem>
                    <Menu
                        trigger={
                            <BreadcrumbEllipsis
                                className={styles.breadcrumbEllipsis}
                                render={<button aria-label="Parent directories" disabled={disabled} type="button" />}
                            />
                        }
                    >
                        {collapsed.map((segment) => (
                            <MenuItem
                                icon={<Folder />}
                                key={segment.path}
                                onClick={() => {
                                    onNavigate(segment.path);
                                }}
                            >
                                {segment.label}
                            </MenuItem>
                        ))}
                    </Menu>
                </BreadcrumbItem>
                {parent === undefined ? null : (
                    <>
                        <BreadcrumbSeparator>/</BreadcrumbSeparator>
                        <BreadcrumbItem>
                            <BreadcrumbLink
                                className={styles.breadcrumbLink}
                                render={
                                    <button
                                        disabled={disabled}
                                        onClick={() => {
                                            onNavigate(parent.path);
                                        }}
                                        type="button"
                                    />
                                }
                            >
                                {parent.label}
                            </BreadcrumbLink>
                        </BreadcrumbItem>
                    </>
                )}
                <BreadcrumbSeparator>/</BreadcrumbSeparator>
                <BreadcrumbItem>
                    <BreadcrumbPage>{last.label}</BreadcrumbPage>
                </BreadcrumbItem>
            </BreadcrumbList>
        </Breadcrumb>
    );
}

function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function joinDirectoryPath(parentPath: string, childName: string): string {
    if (parentPath.endsWith("/") || parentPath.endsWith("\\")) {
        return `${parentPath}${childName}`;
    }
    const separator = parentPath.includes("\\") ? "\\" : "/";
    return `${parentPath}${separator}${childName}`;
}

function runDirectoryFetch(
    listDirectories: CreateSessionListDirectories,
    latestList: LatestWins,
    targetPath: string | undefined,
    onLoaded: (listing: DirectoryListResponse) => void,
    onError: (message: string) => void,
): void {
    const { opId, signal } = latestList.begin();

    void listDirectories(targetPath, { signal })
        .then((listing) => {
            if (!latestList.isCurrent(opId) || signal.aborted) {
                return;
            }
            latestList.finish(opId);
            onLoaded(listing);
        })
        .catch((error: unknown) => {
            if (!latestList.isCurrent(opId) || signal.aborted) {
                return;
            }
            latestList.finish(opId);
            onError(formatError(error));
        });
}

function splitPathSegments(fullPath: string): PathSegment[] {
    const trimmed = fullPath.trim();
    if (trimmed === "") {
        return [];
    }

    const segments: PathSegment[] = [];
    const windowsDrive = /^([A-Za-z]:)([\\/]*)(.*)$/u.exec(trimmed);
    let currentPath = "";
    let remainder: string;

    if (windowsDrive !== null) {
        const drive = windowsDrive[1] ?? "";
        const slash = windowsDrive[2] === "" ? "\\" : (windowsDrive[2]?.[0] ?? "\\");
        remainder = windowsDrive[3] ?? "";
        currentPath = `${drive}${slash}`;
        segments.push({ label: drive, path: currentPath });
    } else if (trimmed.startsWith("/")) {
        currentPath = "/";
        remainder = trimmed.replace(/^\/+/u, "");
        segments.push({ label: "/", path: "/" });
    } else {
        remainder = trimmed;
    }

    const parts = remainder.split(/[\\/]+/u).filter((part) => part !== "");
    for (const part of parts) {
        currentPath = currentPath === "" ? part : joinDirectoryPath(currentPath, part);
        segments.push({ label: part, path: currentPath });
    }

    return segments;
}
