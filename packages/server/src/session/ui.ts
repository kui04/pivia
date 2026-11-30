import type {
    ExtensionUIContext,
    ExtensionUIDialogOptions,
    ExtensionWidgetOptions,
    RpcExtensionUIRequest,
    RpcExtensionUIResponse,
} from "@earendil-works/pi-coding-agent";
import type { SessionUiDialogRequest, SessionUiState, SessionUiWidget } from "@pivia/protocol";

import { randomUUID } from "node:crypto";

/** What a {@link SessionUiBridge} publishes to its owner. */
export type SessionUiBridgeEvent =
    | { readonly id: string; readonly type: "resolved" }
    | { readonly request: RpcExtensionUIRequest; readonly type: "request" };

/** Options for {@link SessionUiBridge}. */
export interface SessionUiBridgeOptions {
    /** Receives every request and every dialog resolution; must not throw. */
    readonly onEvent: (event: SessionUiBridgeEvent) => void;
}

/** One dialog the bridge holds until a client answers it or it expires. */
interface PendingDialog {
    readonly request: SessionUiDialogRequest;
    /** Resolve the extension's promise with one answer. */
    readonly settle: (response: RpcExtensionUIResponse) => void;
}

/** Component factory an extension may pass to `setWidget`; rendering it needs a terminal. */
type WidgetFactory = (...args: never[]) => unknown;

/**
 * Extension UI context of one session runtime.
 *
 * It follows Pi's RPC mode rather than its terminal mode. Dialogs wait for a client answer and
 * resolve with their default when the extension aborts, the timeout expires, or the session is
 * replaced. The one-way calls become messages that the client applies itself. The members that
 * render terminal components do nothing, because no client can hold a TUI component; `ctx.ui.theme`
 * is the one member left out, because a theme is a TUI object with no server-side meaning.
 *
 * Chrome set through `setStatus`, `setWidget`, and `setTitle` is kept, so a client that attaches
 * later still sees it. {@link reset} drops it when the runtime replaces the session: it belonged to
 * the previous session or to the previous extension set.
 */
export class SessionUiBridge {
    /** The context the runtime binds its extensions with. */
    get uiContext(): ExtensionUIContext {
        return this.#context;
    }

    readonly #context: ExtensionUIContext;
    readonly #pending = new Map<string, PendingDialog>();
    readonly #report: (event: SessionUiBridgeEvent) => void;
    readonly #statuses = new Map<string, string>();
    #title: null | string = null;
    readonly #widgets = new Map<string, SessionUiWidget>();

    constructor(options: SessionUiBridgeOptions) {
        this.#report = options.onEvent;

        // Only the members an extension can reach from a server are real. The remainder render
        // terminal components, which this bridge cannot offer, so they accept the call and do
        // nothing instead of failing an extension that calls them.
        const context: Partial<ExtensionUIContext> = {
            addAutocompleteProvider() {},
            confirm: (title, message, options) =>
                this.#ask(
                    {
                        id: randomUUID(),
                        message,
                        method: "confirm",
                        title,
                        type: "extension_ui_request",
                        ...timeoutOf(options),
                    },
                    false,
                    readConfirmed,
                    options,
                ),
            // A custom component needs a terminal, so this resolves without one. The cast is needed
            // because the SDK types the result as the caller's `T`.
            custom: (() => Promise.resolve(undefined)) as ExtensionUIContext["custom"],
            editor: (title, prefill) =>
                this.#ask(
                    {
                        id: randomUUID(),
                        method: "editor",
                        title,
                        type: "extension_ui_request",
                        ...(prefill === undefined ? {} : { prefill }),
                    },
                    undefined,
                    readValue,
                ),
            getAllThemes: () => [],
            getEditorComponent: () => undefined,
            getEditorText: () => "",
            getTheme: () => undefined,
            getToolsExpanded: () => false,
            input: (title, placeholder, options) =>
                this.#ask(
                    {
                        id: randomUUID(),
                        method: "input",
                        title,
                        type: "extension_ui_request",
                        ...(placeholder === undefined ? {} : { placeholder }),
                        ...timeoutOf(options),
                    },
                    undefined,
                    readValue,
                    options,
                ),
            notify: (message, type) => {
                this.#emitRequest({
                    id: randomUUID(),
                    message,
                    method: "notify",
                    type: "extension_ui_request",
                    ...(type === undefined ? {} : { notifyType: type }),
                });
            },
            onTerminalInput: () => () => {},
            pasteToEditor: this.#setEditorText,
            select: (title, options, dialogOptions) =>
                this.#ask(
                    {
                        id: randomUUID(),
                        method: "select",
                        options,
                        title,
                        type: "extension_ui_request",
                        ...timeoutOf(dialogOptions),
                    },
                    undefined,
                    readValue,
                    dialogOptions,
                ),
            setEditorComponent() {},
            setEditorText: this.#setEditorText,
            setFooter() {},
            setHeader() {},
            setHiddenThinkingLabel() {},
            setStatus: (key, text) => {
                if (text === undefined) {
                    this.#statuses.delete(key);
                } else {
                    this.#statuses.set(key, text);
                }
                this.#emitRequest({
                    id: randomUUID(),
                    method: "setStatus",
                    statusKey: key,
                    statusText: text,
                    type: "extension_ui_request",
                });
            },
            setTheme: () => ({ error: "Theme switching needs a terminal.", success: false }),
            setTitle: (title) => {
                this.#title = title;
                this.#emitRequest({
                    id: randomUUID(),
                    method: "setTitle",
                    title,
                    type: "extension_ui_request",
                });
            },
            setToolsExpanded() {},
            setWidget: this.#setWidget,
            setWorkingIndicator() {},
            setWorkingMessage() {},
            setWorkingVisible() {},
        };

        this.#context = context as ExtensionUIContext;
    }

    /** Dialogs that still wait for an answer, in the order the extensions opened them. */
    pendingDialogs(): SessionUiDialogRequest[] {
        return [...this.#pending.values()].map((dialog) => dialog.request);
    }

    /**
     * Drop the chrome and cancel every pending dialog.
     *
     * The runtime calls this before it invalidates a session. Chrome belonged to the previous
     * session or extension set, and a dialog no client can answer any more must not keep an
     * extension's promise pending forever.
     */
    reset(): void {
        for (const dialog of [...this.#pending.values()]) {
            dialog.settle({ cancelled: true, id: dialog.request.id, type: "extension_ui_response" });
        }
        this.#statuses.clear();
        this.#title = null;
        this.#widgets.clear();
    }

    /** Answer one pending dialog; returns false when the id is unknown or already settled. */
    respond(response: RpcExtensionUIResponse): boolean {
        const dialog = this.#pending.get(response.id);
        if (dialog === undefined) {
            return false;
        }
        dialog.settle(response);
        return true;
    }

    /** Chrome a client needs to render the session body, including a client that attaches late. */
    uiState(): SessionUiState {
        return {
            statuses: [...this.#statuses].map(([key, text]) => ({ key, text })),
            title: this.#title,
            widgets: [...this.#widgets.values()],
        };
    }

    /**
     * Open one dialog and publish it.
     *
     * The promise never rejects: a cancelled, aborted, expired, or replaced dialog resolves with
     * `defaultValue`, which is what Pi's RPC mode does and what an extension expects from a dialog
     * the user dismissed.
     */
    #ask<TResult>(
        request: SessionUiDialogRequest,
        defaultValue: TResult,
        read: (response: RpcExtensionUIResponse) => TResult,
        options?: ExtensionUIDialogOptions,
    ): Promise<TResult> {
        if (options?.signal?.aborted === true) {
            return Promise.resolve(defaultValue);
        }
        return new Promise<TResult>((resolve) => {
            let settled = false;
            let timer: NodeJS.Timeout | undefined;
            const finish = (value: TResult): void => {
                if (settled) {
                    return;
                }
                settled = true;
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
                options?.signal?.removeEventListener("abort", dismiss);
                this.#pending.delete(request.id);
                this.#report({ id: request.id, type: "resolved" });
                resolve(value);
            };
            const dismiss = (): void => {
                finish(defaultValue);
            };

            options?.signal?.addEventListener("abort", dismiss, { once: true });
            if (options?.timeout !== undefined) {
                timer = setTimeout(dismiss, options.timeout);
                // An unanswered dialog must not keep the process alive at shutdown.
                timer.unref();
            }
            // Register before publishing, so an answer that arrives immediately finds the dialog.
            this.#pending.set(request.id, { request, settle: (response) => finish(read(response)) });
            this.#emitRequest(request);
        });
    }

    #emitRequest(request: RpcExtensionUIRequest): void {
        this.#report({ request, type: "request" });
    }

    readonly #setEditorText = (text: string): void => {
        this.#emitRequest({
            id: randomUUID(),
            method: "set_editor_text",
            text,
            type: "extension_ui_request",
        });
    };

    readonly #setWidget = (
        key: string,
        content: readonly string[] | undefined | WidgetFactory,
        options?: ExtensionWidgetOptions,
    ): void => {
        if (typeof content === "function") {
            // A component needs a terminal to render; Pi's RPC mode ignores these calls as well.
            return;
        }
        if (content === undefined) {
            this.#widgets.delete(key);
            this.#emitRequest({
                id: randomUUID(),
                method: "setWidget",
                type: "extension_ui_request",
                widgetKey: key,
                widgetLines: undefined,
            });
            return;
        }
        const widget: SessionUiWidget = {
            key,
            lines: [...content],
            placement: options?.placement ?? "aboveEditor",
        };
        this.#widgets.set(key, widget);
        this.#emitRequest({
            id: randomUUID(),
            method: "setWidget",
            type: "extension_ui_request",
            widgetKey: key,
            widgetLines: widget.lines,
            ...(options?.placement === undefined ? {} : { widgetPlacement: options.placement }),
        });
    };
}

/** Read the answer of a confirm dialog; a cancelled dialog reads as `false`. */
function readConfirmed(response: RpcExtensionUIResponse): boolean {
    return "confirmed" in response ? response.confirmed : false;
}

/** Read the answer of a select, input, or editor dialog; a cancelled dialog reads as `undefined`. */
function readValue(response: RpcExtensionUIResponse): string | undefined {
    return "value" in response ? response.value : undefined;
}

/** Timeout field of a dialog request, left out when the extension set none. */
function timeoutOf(options?: ExtensionUIDialogOptions): { readonly timeout?: number } {
    return options?.timeout === undefined ? {} : { timeout: options.timeout };
}
