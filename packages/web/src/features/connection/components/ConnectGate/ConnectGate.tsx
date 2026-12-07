import { Autocomplete } from "@base-ui/react/autocomplete";
import { Button, Field, Form, IconButton, Input, LoadingIndicator } from "@components";
import { Eye, EyeOff, X } from "lucide-react";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";

import type { SavedHost } from "../../store";

import { useConnectionActions, useConnectionStore } from "../../context";
import styles from "./ConnectGate.module.css";

/** Connection and sign-in gate bound directly to {@link ConnectionProvider}. */
export function ConnectGate(): null | ReactElement {
    const status = useConnectionStore((state) => state.status);
    const recentHosts = useConnectionStore((state) => state.recentHosts);
    const actions = useConnectionActions();

    const titleId = useId();
    const passwordRef = useRef<HTMLInputElement>(null);

    const isConnecting = status.phase === "connecting";
    const incomingPrefill = status.phase === "idle" ? (status.prefillHost ?? "") : status.host.httpBaseUrl;
    const [prevPrefill, setPrevPrefill] = useState(incomingPrefill);
    const [hostInput, setHostInput] = useState(incomingPrefill);
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);

    if (incomingPrefill !== prevPrefill) {
        setPrevPrefill(incomingPrefill);
        setHostInput(incomingPrefill);
        if (incomingPrefill.length === 0) {
            setPassword("");
        }
    }

    const failure = status.phase === "idle" ? status.failure : undefined;
    const needsPasswordFocus = status.phase === "idle" && failure?.field === "password";

    useEffect(() => {
        if (needsPasswordFocus) {
            passwordRef.current?.focus();
        }
    }, [needsPasswordFocus]);

    if (status.phase === "connected") {
        return null;
    }

    return (
        <main className={styles.root}>
            <section aria-labelledby={titleId} className={styles.panel}>
                <h1 className={styles.title} id={titleId}>
                    Connect to Pivia
                </h1>
                <p className={styles.lead}>
                    Enter your server address and optional password. Saved sessions and passwordless servers connect
                    with a blank password.
                </p>
                <Form
                    aria-busy={isConnecting || undefined}
                    onFormSubmit={() => {
                        if (isConnecting) {
                            return;
                        }
                        const trimmedHost = hostInput.trim();
                        if (trimmedHost.length === 0) {
                            return;
                        }
                        void actions.connectToHost(trimmedHost, password.length > 0 ? password : undefined);
                    }}
                >
                    <Field description="Example: localhost:3141 or my-host.ts.net" label="Server address" name="host">
                        <Autocomplete.Root
                            disabled={isConnecting}
                            items={recentHosts}
                            itemToStringValue={(entry: SavedHost) => entry.httpBaseUrl}
                            onValueChange={(nextValue) => {
                                setHostInput(nextValue);
                                if (failure !== undefined) {
                                    actions.clearError();
                                }
                            }}
                            openOnInputClick={recentHosts.length > 0}
                            value={hostInput}
                        >
                            <Autocomplete.Input
                                autoCapitalize="none"
                                autoComplete="username"
                                autoCorrect="off"
                                enterKeyHint="next"
                                inputMode="url"
                                placeholder="localhost:3141"
                                render={<Input />}
                                required
                                spellCheck={false}
                                type="text"
                            />
                            <Autocomplete.Portal>
                                <Autocomplete.Positioner align="start" className={styles.positioner} sideOffset={4}>
                                    <Autocomplete.Popup className={styles.popup}>
                                        <Autocomplete.List className={styles.suggestionList}>
                                            {(entry: SavedHost) => (
                                                <Autocomplete.Row
                                                    className={styles.suggestionRow}
                                                    key={entry.httpBaseUrl}
                                                >
                                                    <Autocomplete.Item className={styles.suggestionItem} value={entry}>
                                                        <span className={styles.suggestionUrl}>
                                                            {entry.httpBaseUrl}
                                                        </span>
                                                        {entry.token === undefined ? null : (
                                                            <span className={styles.suggestionBadge}>Saved</span>
                                                        )}
                                                    </Autocomplete.Item>
                                                    <IconButton
                                                        className={styles.suggestionRemove}
                                                        label={`Remove ${entry.httpBaseUrl}`}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            actions.removeRecentHost(entry.httpBaseUrl);
                                                        }}
                                                        onMouseDown={(event) => {
                                                            // Keep focus on the input when deleting a suggestion row.
                                                            event.preventDefault();
                                                        }}
                                                        size="sm"
                                                        type="button"
                                                    >
                                                        <X />
                                                    </IconButton>
                                                </Autocomplete.Row>
                                            )}
                                        </Autocomplete.List>
                                    </Autocomplete.Popup>
                                </Autocomplete.Positioner>
                            </Autocomplete.Portal>
                        </Autocomplete.Root>
                    </Field>

                    <Field
                        description="Leave blank for saved sessions or servers without a password."
                        label="Password"
                        name="password"
                    >
                        <div className={styles.passwordField}>
                            <Input
                                autoComplete="current-password"
                                className={styles.passwordInput}
                                disabled={isConnecting}
                                enterKeyHint="done"
                                onChange={(event) => {
                                    setPassword(event.target.value);
                                    if (failure !== undefined) {
                                        actions.clearError();
                                    }
                                }}
                                placeholder="Optional"
                                ref={passwordRef}
                                type={showPassword ? "text" : "password"}
                                value={password}
                            />
                            <IconButton
                                aria-pressed={showPassword}
                                className={styles.passwordToggle}
                                disabled={isConnecting}
                                label={showPassword ? "Hide password" : "Show password"}
                                onClick={() => setShowPassword((prev) => !prev)}
                                size="sm"
                                type="button"
                            >
                                {showPassword ? <EyeOff /> : <Eye />}
                            </IconButton>
                        </div>
                    </Field>

                    <Button className={styles.submit} disabled={isConnecting} size="lg" type="submit">
                        <span aria-hidden="true" className={styles.connectIconSlot}>
                            <LoadingIndicator
                                className={styles.connectIcon}
                                kind="connect"
                                size={16}
                                status={isConnecting ? "loading" : "done"}
                            />
                        </span>
                        {isConnecting ? "Connecting..." : "Connect"}
                    </Button>
                </Form>
            </section>
        </main>
    );
}
