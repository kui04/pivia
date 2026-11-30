import type { SessionBranchResponse, SessionCommandResponse, SessionConfig, SessionTranscript } from "@pivia/protocol";

import { sessionEndpoints } from "@pivia/protocol";

import type { ServerApp } from "../app.ts";
import type { SessionRegistry } from "./registry.ts";

import { sendApiError } from "../http/errors.ts";
import { executeSessionCommand } from "./commands.ts";
import { toSessionConfig } from "./wire/index.ts";

/**
 * Largest command body the server accepts.
 *
 * A prompt may carry images as base64, and one screenshot is easily a few megabytes. Every other
 * route keeps Fastify's one-megabyte default.
 */
const MAX_COMMAND_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Register the session HTTP endpoints.
 *
 * A request reaches a session through the runtime its socket attached. A transcript above the
 * inline size arrives on that socket as `entries: { mode: "fetch" }`, and a command acts on the
 * runtime the socket opened; the routes therefore never open a runtime of their own. A second one
 * on the same session file would overwrite the first one's leaf, and Pi does not lock the file.
 */
export function registerSessionRoutes(app: ServerApp, registry: SessionRegistry): void {
    app.post(
        sessionEndpoints.sessionBranch.path,
        { schema: sessionEndpoints.sessionBranch.schema },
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

    app.post(
        sessionEndpoints.sessionCommand.path,
        { bodyLimit: MAX_COMMAND_BODY_BYTES, schema: sessionEndpoints.sessionCommand.schema },
        async (request, reply): Promise<SessionCommandResponse | undefined> => {
            const runtime = registry.runtimeOf(request.params.id);
            if (runtime === undefined) {
                // The client is between sockets; reconnecting gives it a snapshot and a live runtime.
                sendApiError(reply, 409, "The session is not attached.");
                return undefined;
            }
            try {
                return await executeSessionCommand(runtime.session, request.body);
            } catch (error) {
                // The SDK refuses a command before accepting anything, for example for an unknown
                // model or a prompt during a run without `streamingBehavior`. It publishes no error
                // taxonomy, so its message is the only detail a client can act on.
                request.log.warn(
                    { command: request.body.type, err: error, sessionId: request.params.id },
                    "session command rejected",
                );
                sendApiError(reply, 400, error instanceof Error ? error.message : "The command was rejected.");
                return undefined;
            }
        },
    );

    app.get(
        sessionEndpoints.sessionConfig.path,
        { schema: sessionEndpoints.sessionConfig.schema },
        (request, reply): SessionConfig | undefined => {
            const runtime = registry.runtimeOf(request.params.id);
            if (runtime === undefined) {
                sendApiError(reply, 409, "The session is not attached.");
                return undefined;
            }
            const session = runtime.session;
            return toSessionConfig({
                extensionCommands: session.extensionRunner.getRegisteredCommands(),
                models: session.modelRuntime.getAvailableSnapshot(),
                promptTemplates: session.promptTemplates,
                skills: session.resourceLoader.getSkills().skills,
            });
        },
    );

    app.get(
        sessionEndpoints.sessionTranscript.path,
        { schema: sessionEndpoints.sessionTranscript.schema },
        (request, reply): SessionTranscript | undefined => {
            const runtime = registry.runtimeOf(request.params.id);
            if (runtime === undefined) {
                // The client is between sockets, or it lost the attachment that told it to fetch.
                // Reconnecting the session socket gives it a fresh snapshot with the same slice.
                sendApiError(reply, 409, "The session is not attached.");
                return undefined;
            }
            return runtime.transcript(request.query, Number.POSITIVE_INFINITY);
        },
    );

    app.post(
        sessionEndpoints.sessionUiResponse.path,
        { schema: sessionEndpoints.sessionUiResponse.schema },
        (request, reply): void => {
            const runtime = registry.runtimeOf(request.params.id);
            if (runtime === undefined) {
                sendApiError(reply, 409, "The session is not attached.");
                return;
            }
            // The bridge cannot tell an id that never existed from one that already timed out, and
            // either way the dialog is gone.
            if (!runtime.ui.respond(request.body)) {
                sendApiError(reply, 409, "The dialog is not waiting for an answer.");
                return;
            }
            reply.code(204).send();
        },
    );
}
