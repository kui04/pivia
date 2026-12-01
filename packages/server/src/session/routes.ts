import type { SessionBranchResponse, SessionTranscript } from "@pivia/protocol";

import { sessionHttpEndpoints } from "@pivia/protocol";

import type { ServerApp } from "../http/app.ts";
import type { SessionRegistry } from "./registry.ts";

import { sendApiError } from "../http/errors.ts";

/** Options for {@link registerSessionRoutes}. */
export interface SessionRoutesOptions {
    readonly registry: SessionRegistry;
}

/**
 * Register the session HTTP endpoints.
 *
 * `branch` operates on a session file (open or on disk) so a client can fork before attaching.
 * `transcript` serves slices larger than the inline socket budget for an already attached runtime;
 * reading never opens a runtime of its own, because Pi does not lock session files and a second
 * runtime would overwrite the first one's leaf.
 */
export function registerSessionRoutes(app: ServerApp, options: SessionRoutesOptions): void {
    const { registry } = options;
    app.post(
        sessionHttpEndpoints.sessionBranch.path,
        { schema: sessionHttpEndpoints.sessionBranch.schema },
        async (request, reply): Promise<SessionBranchResponse | undefined> => {
            const outcome = await registry.branch(request.params.id, request.body);
            switch (outcome.kind) {
                case "created":
                    reply.code(201);
                    return outcome.response;
                case "empty":
                    sendApiError(reply, 409, "The branch would hold no conversation.");
                    return undefined;
                case "invalid":
                    sendApiError(reply, 400, outcome.message);
                    return undefined;
                case "not-found":
                    sendApiError(reply, 404, "Session not found.");
                    return undefined;
            }
        },
    );

    app.get(
        sessionHttpEndpoints.sessionTranscript.path,
        { schema: sessionHttpEndpoints.sessionTranscript.schema },
        (request, reply): SessionTranscript | undefined => {
            const runtime = registry.runtimeOf(request.params.id);
            if (runtime === undefined) {
                // The client is between sockets, or it lost the attachment that told it to fetch.
                // Reattaching on `/ws` gives it a fresh snapshot with the same slice.
                sendApiError(reply, 409, "The session is not attached.");
                return undefined;
            }
            return runtime.transcript(request.query, Number.POSITIVE_INFINITY);
        },
    );
}
