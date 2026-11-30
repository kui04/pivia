import { authEndpoints } from "./auth.ts";
import { fsEndpoints } from "./fs.ts";
import { healthEndpoints } from "./health.ts";
import { sessionEndpoints, sessionStreamEndpoints } from "./session/index.ts";
import { workspaceEndpoints } from "./workspace/index.ts";

export * from "./auth.ts";
export * from "./endpoint.ts";
export * from "./errors.ts";
export * from "./fs.ts";
export * from "./health.ts";
export * from "./heartbeat.ts";
export * from "./session/index.ts";
export * from "./workspace/index.ts";

/** Single source of truth for every HTTP endpoint path, method, auth visibility, and schema. */
export const HTTP_ENDPOINTS = {
    ...authEndpoints,
    ...fsEndpoints,
    ...healthEndpoints,
    ...sessionEndpoints,
};

/** Key union of all registered HTTP endpoints. */
export type HttpEndpointKey = keyof typeof HTTP_ENDPOINTS;

/** Union of all registered HTTP endpoint descriptors. */
export type KnownHttpEndpoint = (typeof HTTP_ENDPOINTS)[HttpEndpointKey];

/** Single source of truth for every WebSocket endpoint path, handshake schema, and message union. */
export const WS_ENDPOINTS = {
    ...sessionStreamEndpoints,
    ...workspaceEndpoints,
};

/** Union of all registered WebSocket endpoint descriptors. */
export type KnownWsEndpoint = (typeof WS_ENDPOINTS)[WsEndpointKey];

/** Key union of all registered WebSocket endpoints. */
export type WsEndpointKey = keyof typeof WS_ENDPOINTS;
