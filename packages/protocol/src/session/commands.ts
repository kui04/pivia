import type { ImageContent } from "@earendil-works/pi-ai";
import type { RpcCommand, RpcExtensionUIResponse, RpcResponse } from "@earendil-works/pi-coding-agent";

import { Type } from "typebox";

import { type SessionModelInfo, SessionModelInfoSchema, SessionThinkingLevelSchema } from "./state.ts";

/** Image attachment, carried verbatim from the Pi SDK. */
export const ImageContentSchema = Type.Unsafe<ImageContent>({});

/** Outcome of an accepted prompt, derived from the SDK RPC response. */
export type PromptDisposition = Extract<RpcResponse, { command: "prompt" }>["data"]["disposition"];

/** Outcome of a queued steer or follow-up message, derived from the SDK RPC response. */
export type QueuedInputDisposition = Extract<RpcResponse, { command: "steer" }>["data"]["disposition"];

/** Outcome of an accepted prompt. */
export const PromptDispositionSchema = Type.Union([
    Type.Literal("handled"),
    Type.Literal("queued"),
    Type.Literal("started"),
]);

/** Outcome of a queued steer or follow-up message. */
export const QueuedInputDispositionSchema = Type.Union([Type.Literal("handled"), Type.Literal("queued")]);

/**
 * One client command for an open session.
 *
 * Derived from the SDK `RpcCommand` union with the JSONL correlation id removed, so a Pi command
 * change lands here as a compile error.
 *
 * The endpoint acts on an open session runtime, which the session WebSocket attaches. When no
 * runtime is open the server answers 409 `conflict`; the client reconnects the socket and retries.
 * `get_state` is not a command because the snapshot and `session:state` messages already carry it.
 *
 * `prompt` starts a run, or queues while one is active when `streamingBehavior` is set. `steer` and
 * `follow_up` only queue: the SDK delivers them at the next turn boundary and does not require an
 * active run, so they are valid on an idle session too.
 */
export type SessionCommand = CommandWithoutId<
    Extract<
        RpcCommand,
        {
            type:
                | "abort"
                | "clear_queue"
                | "compact"
                | "follow_up"
                | "prompt"
                | "set_model"
                | "set_session_name"
                | "set_thinking_level"
                | "steer";
        }
    >
>;

type CommandWithoutId<TCommand extends RpcCommand> = TCommand extends unknown ? Omit<TCommand, "id"> : never;

/** One client command for an open session. */
export const SessionCommandSchema = Type.Union([
    Type.Object(
        {
            type: Type.Literal("abort"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            type: Type.Literal("clear_queue"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            customInstructions: Type.Optional(Type.String()),
            type: Type.Literal("compact"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            images: Type.Optional(Type.Array(ImageContentSchema)),
            message: Type.String({ minLength: 1 }),
            type: Type.Literal("follow_up"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            images: Type.Optional(Type.Array(ImageContentSchema)),
            message: Type.String({ minLength: 1 }),
            streamingBehavior: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
            type: Type.Literal("prompt"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            modelId: Type.String({ minLength: 1 }),
            provider: Type.String({ minLength: 1 }),
            type: Type.Literal("set_model"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            /** The server trims the value; a name of only whitespace is rejected by the Pi SDK. */
            name: Type.String({ pattern: "\\S" }),
            type: Type.Literal("set_session_name"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            level: SessionThinkingLevelSchema,
            type: Type.Literal("set_thinking_level"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            images: Type.Optional(Type.Array(ImageContentSchema)),
            message: Type.String({ minLength: 1 }),
            type: Type.Literal("steer"),
        },
        { additionalProperties: false },
    ),
]);

/**
 * Result of one accepted command.
 *
 * The `type` repeats the command, so the client narrows the result without tracking which request
 * produced it. A rejected command is an HTTP error with an `ApiErrorResponse` body.
 */
export const SessionCommandResponseSchema = Type.Union([
    Type.Object(
        {
            type: Type.Literal("abort"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            followUp: Type.Array(Type.String()),
            steering: Type.Array(Type.String()),
            type: Type.Literal("clear_queue"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            type: Type.Literal("compact"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            disposition: QueuedInputDispositionSchema,
            type: Type.Literal("follow_up"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            disposition: PromptDispositionSchema,
            type: Type.Literal("prompt"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            model: SessionModelInfoSchema,
            type: Type.Literal("set_model"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            type: Type.Literal("set_session_name"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            type: Type.Literal("set_thinking_level"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            disposition: QueuedInputDispositionSchema,
            type: Type.Literal("steer"),
        },
        { additionalProperties: false },
    ),
]);

/** Result of one accepted command. */
export type SessionCommandResponse =
    | { readonly disposition: PromptDisposition; readonly type: "prompt" }
    | { readonly disposition: QueuedInputDisposition; readonly type: "follow_up" }
    | { readonly disposition: QueuedInputDisposition; readonly type: "steer" }
    | { readonly followUp: string[]; readonly steering: string[]; readonly type: "clear_queue" }
    | { readonly model: SessionModelInfo; readonly type: "set_model" }
    | { readonly type: "abort" }
    | { readonly type: "compact" }
    | { readonly type: "set_session_name" }
    | { readonly type: "set_thinking_level" };

/** Answer to one extension dialog, carried verbatim from the Pi SDK RPC protocol. */
export type SessionUiResponse = RpcExtensionUIResponse;

/** Answer to one extension dialog. */
export const SessionUiResponseSchema = Type.Union([
    Type.Object(
        {
            cancelled: Type.Literal(true),
            id: Type.String({ minLength: 1 }),
            type: Type.Literal("extension_ui_response"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            confirmed: Type.Boolean(),
            id: Type.String({ minLength: 1 }),
            type: Type.Literal("extension_ui_response"),
        },
        { additionalProperties: false },
    ),
    Type.Object(
        {
            id: Type.String({ minLength: 1 }),
            type: Type.Literal("extension_ui_response"),
            value: Type.String(),
        },
        { additionalProperties: false },
    ),
]);
