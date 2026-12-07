import type {
    AuthLoginResponse,
    AuthLogoutResponse,
    AuthStatusResponse,
    CatalogStreamMessage,
    DirectoryListResponse,
    HealthResponse,
    SessionBranchRequest,
    SessionBranchResponse,
    SessionCommand,
    SessionStreamMessage,
    SessionTranscript,
    SessionTranscriptQuery,
    SessionUiResponse,
    WsErrorMessage,
} from "@pivia/protocol";

import { HTTP_ENDPOINTS } from "@pivia/protocol";

import type { NormalizedHost } from "./host";
import type { WsClientOptions, WsConnectionStatus, WsPushMessage, WsResponseByRequestType } from "./ws";

import { createHttpClient } from "./http";
import { createWsClient } from "./ws";

/** Per-call HTTP options supporting `AbortSignal` and overriding target host or token. */
export interface HostRequestOptions {
    readonly baseUrl?: string | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly token?: string | undefined;
}

/** Semantic API facade over the Pivia HTTP endpoints and multiplexed `/ws` socket. */
export interface PiviaClient {
    attachSession(
        sessionId: string,
        cursor?: SessionTranscriptQuery,
    ): Promise<WsResponseByRequestType["session:attach"]>;
    authStatus(options?: HostRequestOptions): Promise<AuthStatusResponse>;
    branchSession(
        sessionId: string,
        body?: SessionBranchRequest,
        options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SessionBranchResponse>;
    connectSocket(): void;
    createSession(cwd: string): Promise<WsResponseByRequestType["session:create"]>;
    detachSession(sessionId: string): Promise<WsResponseByRequestType["session:detach"]>;
    disconnectSocket(): void;
    getSocketStatus(): WsConnectionStatus;
    getTranscript(
        sessionId: string,
        query?: SessionTranscriptQuery,
        options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<SessionTranscript>;
    health(options?: Omit<HostRequestOptions, "token">): Promise<HealthResponse>;
    listDirectories(
        path?: string,
        options?: { readonly signal?: AbortSignal | undefined },
    ): Promise<DirectoryListResponse>;
    login(password: string, options?: Omit<HostRequestOptions, "token">): Promise<AuthLoginResponse>;
    logout(options?: HostRequestOptions): Promise<AuthLogoutResponse>;
    sendSessionCommand(sessionId: string, command: SessionCommand): Promise<WsResponseByRequestType["session:command"]>;
    sendSessionUiResponse(
        sessionId: string,
        response: SessionUiResponse,
    ): Promise<WsResponseByRequestType["session:ui-response"]>;
    subscribeCatalog(listener: (message: CatalogStreamMessage) => void): () => void;
    subscribeSession(listener: (message: SessionStreamMessage) => void): () => void;
    subscribeSocketHandshakeFailure(listener: () => void): () => void;
    subscribeSocketStatus(listener: (status: WsConnectionStatus) => void): () => void;
    subscribeWsError(listener: (message: WsErrorMessage) => void): () => void;
}

/** Dependencies and overrides for {@link createPiviaClient}. */
export interface PiviaClientOptions {
    readonly fetchImpl?: typeof fetch | undefined;
    /** Returns the active normalized host URLs; `undefined` until a host is selected. */
    readonly getHost: () => NormalizedHost | undefined;
    /** Returns the active bearer token; `undefined` when unauthenticated. */
    readonly getToken?: (() => string | undefined) | undefined;
    /** Invoked when a protected HTTP request returns `401`. */
    readonly onUnauthorized?: (() => void) | undefined;
    /** Optional WebSocket timing/factory overrides for tests. */
    readonly wsOptions?:
        | Omit<WsClientOptions, "getToken" | "getWsUrl" | "onHandshakeFailure" | "onMessage" | "onStatusChange">
        | undefined;
}

/** Create the unified HTTP + WebSocket client consumed by stores. */
export function createPiviaClient(options: PiviaClientOptions): PiviaClient {
    const catalogListeners = new Set<(message: CatalogStreamMessage) => void>();
    const handshakeFailureListeners = new Set<() => void>();
    const sessionListeners = new Set<(message: SessionStreamMessage) => void>();
    const statusListeners = new Set<(status: WsConnectionStatus) => void>();
    const wsErrorListeners = new Set<(message: WsErrorMessage) => void>();

    const http = createHttpClient({
        fetchImpl: options.fetchImpl,
        getBaseUrl: () => options.getHost()?.httpBaseUrl,
        getToken: options.getToken,
        onUnauthorized: options.onUnauthorized,
    });

    const dispatchPush = (message: WsPushMessage): void => {
        switch (message.type) {
            case "catalog:remove":
            case "catalog:snapshot":
            case "catalog:upsert":
                for (const listener of catalogListeners) {
                    listener(message);
                }
                return;
            case "session:closed":
            case "session:event":
            case "session:extension-error":
            case "session:replaced":
            case "session:snapshot":
            case "session:state":
            case "session:transcript":
            case "session:ui-request":
            case "session:ui-resolved":
                for (const listener of sessionListeners) {
                    listener(message);
                }
                return;
            case "ws:error":
                for (const listener of wsErrorListeners) {
                    listener(message);
                }
                return;
        }
    };

    const ws = createWsClient({
        ...options.wsOptions,
        getToken: options.getToken,
        getWsUrl: () => options.getHost()?.wsUrl,
        onHandshakeFailure: () => {
            for (const listener of handshakeFailureListeners) {
                listener();
            }
        },
        onMessage: dispatchPush,
        onStatusChange: (status) => {
            for (const listener of statusListeners) {
                listener(status);
            }
        },
    });

    return {
        attachSession(sessionId, cursor) {
            return ws.request({
                sessionId,
                type: "session:attach",
                ...(cursor?.entriesVersion === undefined ? {} : { entriesVersion: cursor.entriesVersion }),
                ...(cursor?.since === undefined ? {} : { since: cursor.since }),
            });
        },

        authStatus(requestOptions) {
            return http.request({
                baseUrlOverride: requestOptions?.baseUrl,
                endpoint: HTTP_ENDPOINTS.authStatus,
                signal: requestOptions?.signal,
                tokenOverride: requestOptions?.token,
            });
        },

        branchSession(sessionId, body, requestOptions) {
            return http.request({
                body: body ?? {},
                endpoint: HTTP_ENDPOINTS.sessionBranch,
                params: { id: sessionId },
                signal: requestOptions?.signal,
            });
        },

        connectSocket() {
            ws.connect();
        },

        createSession(cwd) {
            return ws.request({ cwd, type: "session:create" });
        },

        detachSession(sessionId) {
            return ws.request({ sessionId, type: "session:detach" });
        },

        disconnectSocket() {
            ws.disconnect();
        },

        getSocketStatus() {
            return ws.getStatus();
        },

        getTranscript(sessionId, query, requestOptions) {
            return http.request({
                endpoint: HTTP_ENDPOINTS.sessionTranscript,
                params: { id: sessionId },
                query: query === undefined ? undefined : { entriesVersion: query.entriesVersion, since: query.since },
                signal: requestOptions?.signal,
            });
        },

        health(requestOptions) {
            return http.request({
                baseUrlOverride: requestOptions?.baseUrl,
                endpoint: HTTP_ENDPOINTS.health,
                signal: requestOptions?.signal,
            });
        },

        listDirectories(path, requestOptions) {
            return http.request({
                endpoint: HTTP_ENDPOINTS.fsDirectories,
                query: path === undefined ? undefined : { path },
                signal: requestOptions?.signal,
            });
        },

        login(password, requestOptions) {
            return http.request({
                baseUrlOverride: requestOptions?.baseUrl,
                body: { password },
                endpoint: HTTP_ENDPOINTS.authLogin,
                signal: requestOptions?.signal,
            });
        },

        logout(requestOptions) {
            return http.request({
                baseUrlOverride: requestOptions?.baseUrl,
                endpoint: HTTP_ENDPOINTS.authLogout,
                signal: requestOptions?.signal,
                tokenOverride:
                    requestOptions?.token ?? (requestOptions?.baseUrl === undefined ? options.getToken?.() : undefined),
            });
        },

        sendSessionCommand(sessionId, command) {
            return ws.request({ command, sessionId, type: "session:command" });
        },

        sendSessionUiResponse(sessionId, response) {
            return ws.request({ response, sessionId, type: "session:ui-response" });
        },

        subscribeCatalog(listener) {
            catalogListeners.add(listener);
            return () => {
                catalogListeners.delete(listener);
            };
        },

        subscribeSession(listener) {
            sessionListeners.add(listener);
            return () => {
                sessionListeners.delete(listener);
            };
        },

        subscribeSocketHandshakeFailure(listener) {
            handshakeFailureListeners.add(listener);
            return () => {
                handshakeFailureListeners.delete(listener);
            };
        },

        subscribeSocketStatus(listener) {
            statusListeners.add(listener);
            return () => {
                statusListeners.delete(listener);
            };
        },

        subscribeWsError(listener) {
            wsErrorListeners.add(listener);
            return () => {
                wsErrorListeners.delete(listener);
            };
        },
    };
}
