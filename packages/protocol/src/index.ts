import { authHttpEndpoints } from "./auth.ts";
import { fsHttpEndpoints } from "./fs.ts";
import { healthHttpEndpoints } from "./health.ts";
import { sessionHttpEndpoints } from "./session/index.ts";
import { clientWsEndpoint } from "./ws/index.ts";

export * from "./auth.ts";
export * from "./fs.ts";
export * from "./health.ts";
export * from "./http/index.ts";
export * from "./session/index.ts";
export * from "./workspace/index.ts";
export * from "./ws/index.ts";

/** Single source of truth for every HTTP endpoint path, method, auth visibility, and schema. */
export const HTTP_ENDPOINTS = {
    ...authHttpEndpoints,
    ...fsHttpEndpoints,
    ...healthHttpEndpoints,
    ...sessionHttpEndpoints,
};

/** Key union of all registered HTTP endpoints. */
export type HttpEndpointKey = keyof typeof HTTP_ENDPOINTS;

/** Union of all registered HTTP endpoint descriptors. */
export type KnownHttpEndpoint = (typeof HTTP_ENDPOINTS)[HttpEndpointKey];

/** Single source of truth for every WebSocket endpoint path, handshake schema, and message union. */
export const WS_ENDPOINTS = {
    client: clientWsEndpoint,
};

/** Union of all registered WebSocket endpoint descriptors. */
export type KnownWsEndpoint = (typeof WS_ENDPOINTS)[WsEndpointKey];

/** Key union of all registered WebSocket endpoints. */
export type WsEndpointKey = keyof typeof WS_ENDPOINTS;
