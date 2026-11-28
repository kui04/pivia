import type { DirectoryListQuery } from "../system/types.ts";

import {
    encodeSessionPrefixAnchorQuery,
    parseSessionPathParams,
    parseSessionPrefixAnchor,
    type SessionPathParams,
    type SessionPrefixAnchor,
} from "../sessions/ids.ts";
import {
    appendQuery,
    type HttpParamsEndpoint,
    type HttpParamsQueryEndpoint,
    type HttpQueryEndpoint,
    type HttpStaticEndpoint,
} from "../shared/endpoint.ts";
import { encodeDirectoryListQuery, parseDirectoryListQuery } from "../system/codec.ts";

/** Single source of truth for every HTTP endpoint path, method, auth visibility, and param/query codec. */
export const HTTP_ENDPOINTS = {
    authLogin: {
        buildPath: () => "/api/auth",
        method: "POST",
        pattern: "/api/auth",
        public: true,
    } satisfies HttpStaticEndpoint<"/api/auth", "POST", true>,

    authLogout: {
        buildPath: () => "/api/auth/logout",
        method: "POST",
        pattern: "/api/auth/logout",
        public: true,
    } satisfies HttpStaticEndpoint<"/api/auth/logout", "POST", true>,

    authStatus: {
        buildPath: () => "/api/auth/status",
        method: "GET",
        pattern: "/api/auth/status",
        public: true,
    } satisfies HttpStaticEndpoint<"/api/auth/status", "GET", true>,

    closeSession: {
        buildPath: (params: SessionPathParams) => `/api/sessions/${encodeURIComponent(params.id)}/close`,
        method: "POST",
        parseParams: parseSessionPathParams,
        pattern: "/api/sessions/:id/close",
        public: false,
    } satisfies HttpParamsEndpoint<"/api/sessions/:id/close", "POST", false, SessionPathParams>,

    createSession: {
        buildPath: () => "/api/sessions",
        method: "POST",
        pattern: "/api/sessions",
        public: false,
    } satisfies HttpStaticEndpoint<"/api/sessions", "POST", false>,

    health: {
        buildPath: () => "/api/health",
        method: "GET",
        pattern: "/api/health",
        public: true,
    } satisfies HttpStaticEndpoint<"/api/health", "GET", true>,

    listDirectories: {
        buildPath: (query?: DirectoryListQuery) => appendQuery("/api/fs/directories", encodeDirectoryListQuery(query)),
        encodeQuery: encodeDirectoryListQuery,
        method: "GET",
        parseQuery: parseDirectoryListQuery,
        pattern: "/api/fs/directories",
        public: false,
    } satisfies HttpQueryEndpoint<"/api/fs/directories", "GET", false, DirectoryListQuery>,

    listSessions: {
        buildPath: () => "/api/sessions",
        method: "GET",
        pattern: "/api/sessions",
        public: false,
    } satisfies HttpStaticEndpoint<"/api/sessions", "GET", false>,

    sessionDetail: {
        buildPath: (params: SessionPathParams, query?: SessionPrefixAnchor) =>
            appendQuery(`/api/sessions/${encodeURIComponent(params.id)}`, encodeSessionPrefixAnchorQuery(query)),
        encodeQuery: encodeSessionPrefixAnchorQuery,
        method: "GET",
        parseParams: parseSessionPathParams,
        parseQuery: parseSessionPrefixAnchor,
        pattern: "/api/sessions/:id",
        public: false,
    } satisfies HttpParamsQueryEndpoint<
        "/api/sessions/:id",
        "GET",
        false,
        SessionPathParams,
        SessionPrefixAnchor,
        SessionPrefixAnchor | undefined
    >,
} as const;

/** Union of all registered HTTP endpoint descriptors. */
export type HttpEndpoint = (typeof HTTP_ENDPOINTS)[HttpEndpointKey];

/** Key union of all registered HTTP endpoints. */
export type HttpEndpointKey = keyof typeof HTTP_ENDPOINTS;

/** Literal union of HTTP endpoint patterns that stay public so the login gate can be reached. */
export type PublicApiPath = Extract<HttpEndpoint, { readonly public: true }>["pattern"];

/** API endpoints that stay public so the login gate can be reached, derived from {@link HTTP_ENDPOINTS}. */
export const PUBLIC_API_PATHS: readonly PublicApiPath[] = Object.values(HTTP_ENDPOINTS)
    .filter((endpoint): endpoint is Extract<HttpEndpoint, { readonly public: true }> => endpoint.public)
    .map((endpoint) => endpoint.pattern);
