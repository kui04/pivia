import { type Static, Type } from "typebox";

import { defineHttpEndpoint } from "./endpoint.ts";

/**
 * Query parameters accepted by `GET /api/fs/directories`.
 *
 * A blank or omitted path lists the server working directory.
 */
export const DirectoryListQuerySchema = Type.Object(
    {
        path: Type.Optional(Type.String()),
    },
    { additionalProperties: false },
);

/** Query parameters accepted by `GET /api/fs/directories`. */
export type DirectoryListQuery = Static<typeof DirectoryListQuerySchema>;

/** Response payload returned by `GET /api/fs/directories`. */
export const DirectoryListResponseSchema = Type.Object(
    {
        /** Immediate subdirectory names inside `path`, sorted case-insensitively. */
        directories: Type.Array(Type.String()),
        /** Parent directory path, or `null` at the filesystem root. */
        parent: Type.Union([Type.String(), Type.Null()]),
        /** Canonical resolved directory path on the server. */
        path: Type.String(),
        /** True when `path` holds more subdirectories than the server returns. */
        truncated: Type.Boolean(),
    },
    { additionalProperties: false },
);

/** Response payload returned by `GET /api/fs/directories`. */
export type DirectoryListResponse = Static<typeof DirectoryListResponseSchema>;

/** Filesystem browsing endpoints used by the directory picker. */
export const fsEndpoints = {
    fsDirectories: defineHttpEndpoint({
        method: "GET",
        path: "/api/fs/directories",
        public: false,
        schema: {
            querystring: DirectoryListQuerySchema,
            response: { 200: DirectoryListResponseSchema },
        },
    }),
};
