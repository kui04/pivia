import type { QueueMode, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import type { SessionModelInfo, SessionState } from "@pivia/protocol";

/** Everything {@link toSessionState} reads from an open runtime. */
export interface SessionStateInput {
    readonly autoCompactionEnabled: boolean;
    /** Context usage as the SDK reports it, or `undefined` before the first estimate. */
    readonly contextUsage: ContextUsage | undefined;
    readonly followUpMessages: readonly string[];
    readonly followUpMode: QueueMode;
    readonly isCompacting: boolean;
    readonly isStreaming: boolean;
    /** Selected model, or `undefined` when the session has none. */
    readonly model: Model<Api> | undefined;
    readonly steeringMessages: readonly string[];
    readonly steeringMode: QueueMode;
    readonly thinkingLevel: ThinkingLevel;
}

/**
 * Project a configured model onto the public identity a client may see.
 *
 * Only the fields a client renders travel. `baseUrl`, `cost`, `headers`, and the provider
 * credentials describe the host, so they never leave the server.
 */
export function toSessionModelInfo(model: Model<Api>): SessionModelInfo {
    return {
        contextWindow: model.contextWindow,
        id: model.id,
        name: model.name,
        provider: model.provider,
        reasoning: model.reasoning,
    };
}

/**
 * Build the live state of one session runtime.
 *
 * The SDK exposes the queue contents only as one merged list of messages, so the caller keeps the
 * two per-queue text lists from `queue_update` events and passes them in.
 */
export function toSessionState(input: SessionStateInput): SessionState {
    return {
        autoCompactionEnabled: input.autoCompactionEnabled,
        contextUsage: input.contextUsage ?? null,
        followUpMessages: [...input.followUpMessages],
        followUpMode: input.followUpMode,
        isCompacting: input.isCompacting,
        isStreaming: input.isStreaming,
        model: input.model === undefined ? null : toSessionModelInfo(input.model),
        steeringMessages: [...input.steeringMessages],
        steeringMode: input.steeringMode,
        thinkingLevel: input.thinkingLevel,
    };
}
