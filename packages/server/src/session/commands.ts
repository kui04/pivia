import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { PromptDisposition, SessionCommand, SessionCommandResponse, SessionModelInfo } from "@pivia/protocol";

import { toSessionModelInfo } from "./wire/index.ts";

/** One `prompt` command, narrowed out of the command union. */
type PromptCommand = Extract<SessionCommand, { type: "prompt" }>;

/**
 * Run one command against an open session.
 *
 * A rejected promise means the SDK refused the command before it accepted anything, for example
 * because a model is unknown or a prompt arrived during a run without a queueing behaviour. The
 * caller turns that into an HTTP error. Everything the command starts afterwards reaches clients
 * through the session socket, so the successful answer describes acceptance, not completion.
 */
export async function executeSessionCommand(
    session: AgentSession,
    command: SessionCommand,
): Promise<SessionCommandResponse> {
    switch (command.type) {
        case "abort":
            await session.abort();
            return { type: "abort" };
        case "clear_queue": {
            const queued = session.clearQueue();
            return { followUp: queued.followUp, steering: queued.steering, type: "clear_queue" };
        }
        case "compact":
            await session.compact(command.customInstructions);
            return { type: "compact" };
        case "follow_up":
            return {
                disposition: await session.followUp(command.message, command.images, { source: "rpc" }),
                type: "follow_up",
            };
        case "prompt":
            return { disposition: await prompt(session, command), type: "prompt" };
        case "set_model":
            return {
                model: await setModel(session, command.provider, command.modelId),
                type: "set_model",
            };
        case "set_session_name":
            session.setSessionName(command.name.trim());
            return { type: "set_session_name" };
        case "set_thinking_level":
            session.setThinkingLevel(command.level);
            return { type: "set_thinking_level" };
        case "steer":
            return {
                disposition: await session.steer(command.message, command.images, { source: "rpc" }),
                type: "steer",
            };
    }
}

/**
 * Start a prompt and report how the SDK took it.
 *
 * `prompt` answers `void`; the disposition arrives through `preflightResult`, which Pi's own RPC
 * mode uses for the same reason. The callback can fire after the run ends for a queued prompt, and
 * never fires for a prompt the SDK refused, so both outcomes race here.
 *
 * When a previous run is still settling, the SDK defers the prompt and reports the disposition when
 * it re-runs it, which is why a resolved `prompt` without a callback is not a failure.
 */
async function prompt(session: AgentSession, command: PromptCommand): Promise<PromptDisposition> {
    let accepted = false;
    let settle: ((disposition: PromptDisposition) => void) | undefined;
    let reject: ((error: unknown) => void) | undefined;
    const outcome = new Promise<PromptDisposition>((resolve, rejectOutcome) => {
        settle = resolve;
        reject = rejectOutcome;
    });

    const run = session.prompt(command.message, {
        ...(command.images === undefined ? {} : { images: command.images }),
        ...(command.streamingBehavior === undefined ? {} : { streamingBehavior: command.streamingBehavior }),
        preflightResult: (disposition) => {
            accepted = true;
            settle?.(disposition);
        },
        source: "rpc",
    });
    // A run that failed after acceptance reports it through the event stream, not here.
    void run.catch((error: unknown) => {
        if (!accepted) {
            reject?.(error);
        }
    });

    return await outcome;
}

/** Select one configured model and make it the session model. */
async function setModel(session: AgentSession, provider: string, modelId: string): Promise<SessionModelInfo> {
    const model = session.modelRuntime
        .getAvailableSnapshot()
        .find((candidate) => candidate.provider === provider && candidate.id === modelId);
    if (model === undefined) {
        // The wording Pi's RPC mode uses, so one client message describes both.
        throw new Error(`Model not found: ${provider}/${modelId}`);
    }
    await session.setModel(model);
    return toSessionModelInfo(model);
}
