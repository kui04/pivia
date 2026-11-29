import type { QueueMode, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ContextUsage, RpcSessionState } from "@earendil-works/pi-coding-agent";

import { Type } from "typebox";

/**
 * Estimated context usage, carried verbatim from the Pi SDK.
 *
 * The schema is unconstrained so the SDK type stays the single definition of the shape; only the
 * enclosing state object is validated.
 */
export const ContextUsageSchema = Type.Unsafe<ContextUsage>({});

/** Public model identity sent to clients; never carries credentials or host URLs. */
export const SessionModelInfoSchema = Type.Object(
    {
        contextWindow: Type.Number(),
        id: Type.String(),
        name: Type.String(),
        provider: Type.String(),
        reasoning: Type.Boolean(),
    },
    { additionalProperties: false },
);

/** Public model identity sent to clients; never carries credentials or host URLs. */
export type SessionModelInfo = Pick<Model<Api>, "contextWindow" | "id" | "name" | "provider" | "reasoning">;

/** Reasoning depth supported by the selected model. */
export const SessionThinkingLevelSchema = Type.Union([
    Type.Literal("off"),
    Type.Literal("minimal"),
    Type.Literal("low"),
    Type.Literal("medium"),
    Type.Literal("high"),
    Type.Literal("xhigh"),
    Type.Literal("max"),
]);

/** Reasoning depth supported by the selected model, as the Pi SDK defines it. */
export type SessionThinkingLevel = ThinkingLevel;

/** How queued messages are delivered once the agent reaches an idle point. */
export const SessionQueueModeSchema = Type.Union([Type.Literal("all"), Type.Literal("one-at-a-time")]);

/** How queued messages are delivered once the agent reaches an idle point. */
export type SessionQueueMode = QueueMode;

/**
 * Live state of one open session runtime.
 *
 * The boolean, mode, and level fields keep their SDK `RpcSessionState` type; the model is
 * projected to a credential-free identity, and the queue contents and context usage are added
 * because the SDK state exposes only counts. The message count belongs to the catalog row.
 */
export const SessionStateSchema = Type.Object(
    {
        autoCompactionEnabled: Type.Boolean(),
        /** Estimated context usage, or `null` when the SDK has no estimate yet. */
        contextUsage: Type.Union([ContextUsageSchema, Type.Null()]),
        /** Queued follow-up messages in delivery order. */
        followUpMessages: Type.Array(Type.String()),
        followUpMode: SessionQueueModeSchema,
        isCompacting: Type.Boolean(),
        isStreaming: Type.Boolean(),
        /** Selected model, or `null` when the session has none. */
        model: Type.Union([SessionModelInfoSchema, Type.Null()]),
        /** Queued steering messages in delivery order. */
        steeringMessages: Type.Array(Type.String()),
        steeringMode: SessionQueueModeSchema,
        thinkingLevel: SessionThinkingLevelSchema,
    },
    { additionalProperties: false },
);

/** Live state of one open session runtime. */
export type SessionState = {
    readonly autoCompactionEnabled: RpcSessionState["autoCompactionEnabled"];
    readonly contextUsage: ContextUsage | null;
    readonly followUpMessages: string[];
    readonly followUpMode: RpcSessionState["followUpMode"];
    readonly isCompacting: RpcSessionState["isCompacting"];
    readonly isStreaming: RpcSessionState["isStreaming"];
    readonly model: null | SessionModelInfo;
    readonly steeringMessages: string[];
    readonly steeringMode: RpcSessionState["steeringMode"];
    readonly thinkingLevel: RpcSessionState["thinkingLevel"];
};
