import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "./endpoint.ts";

/** Response payload returned by `GET /api/auth/status`. */
export const AuthStatusResponseSchema = Type.Object(
    {
        authenticated: Type.Boolean(),
        /** True when the server requires a password before it serves other endpoints. */
        authRequired: Type.Boolean(),
    },
    { additionalProperties: false },
);

/** Response payload returned by `GET /api/auth/status`. */
export type AuthStatusResponse = Static<typeof AuthStatusResponseSchema>;

/** Request payload accepted by `POST /api/auth`. */
export const AuthLoginRequestSchema = Type.Object(
    {
        password: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
);

/** Request payload accepted by `POST /api/auth`. */
export type AuthLoginRequest = Static<typeof AuthLoginRequestSchema>;

/** Response payload returned by `POST /api/auth` on success. */
export const AuthLoginResponseSchema = Type.Object(
    {
        authenticated: Type.Literal(true),
    },
    { additionalProperties: false },
);

/** Response payload returned by `POST /api/auth` on success. */
export type AuthLoginResponse = Static<typeof AuthLoginResponseSchema>;

/** Response payload returned by `POST /api/auth/logout`. */
export const AuthLogoutResponseSchema = Type.Object(
    {
        authenticated: Type.Literal(false),
    },
    { additionalProperties: false },
);

/** Response payload returned by `POST /api/auth/logout`. */
export type AuthLogoutResponse = Static<typeof AuthLogoutResponseSchema>;

/** Authentication endpoints; all public so the login gate is reachable before a session exists. */
export const authEndpoints = {
    authLogin: defineHttpEndpoint({
        method: "POST",
        path: "/api/auth",
        public: true,
        schema: {
            body: AuthLoginRequestSchema,
            response: { 200: AuthLoginResponseSchema },
        },
    }),

    authLogout: defineHttpEndpoint({
        method: "POST",
        path: "/api/auth/logout",
        public: true,
        schema: {
            response: { 200: AuthLogoutResponseSchema },
        },
    }),

    authStatus: defineHttpEndpoint({
        method: "GET",
        path: "/api/auth/status",
        public: true,
        schema: {
            response: { 200: AuthStatusResponseSchema },
        },
    }),
};
