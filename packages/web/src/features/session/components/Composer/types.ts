import type { SessionCommand, SessionModelInfo, SessionState, SessionThinkingLevel } from "@pivia/protocol";

import type { SessionImageContent } from "../../store";

/** Unique client-side identifier for one staged image attachment. */
declare const AttachmentIdBrand: unique symbol;
export type AttachmentId = { readonly [AttachmentIdBrand]: "AttachmentId" } & string;

/** Typed failure returned when reading or validating user-supplied image files fails. */
export type AttachmentReadError =
    | { readonly byteLength: number; readonly kind: "too_large"; readonly maxBytes: number; readonly name: string }
    | { readonly kind: "read_failed"; readonly message: string; readonly name: string }
    | { readonly kind: "unsupported_type"; readonly mimeType: string; readonly name: string };

/** Boundary result for reading image attachments from file pickers or clipboard pastes. */
export interface AttachmentReadResult {
    readonly attachments: readonly StagedImageAttachment[];
    readonly errors: readonly AttachmentReadError[];
}

/** Narrow RPC dispatcher contract consumed by the composer and its child pickers. */
export type ComposerCommandSender = (command: SessionCommand) => Promise<unknown>;

/** Mutually exclusive upward popover panels owned by the composer footer. */
export type ComposerPanel = "model" | "none" | "thinking";

/** Runtime phase derived from connection readiness and live {@link SessionState}. */
export type ComposerRuntimePhase =
    | {
          readonly isStreaming: boolean;
          readonly kind: "ready";
          readonly model: null | SessionModelInfo;
          readonly thinkingLevel: SessionThinkingLevel;
      }
    | { readonly kind: "unavailable"; readonly reason: string };

/** Parsed outcome of submitting the composer text and staged attachments. */
export type ComposerSubmission =
    | { readonly args: string; readonly command: LocalSlashCommandName; readonly kind: "local_command" }
    | {
          readonly behavior: "followUp" | "prompt" | "steer";
          readonly images: readonly SessionImageContent[];
          readonly kind: "prompt";
          readonly message: string;
      }
    | { readonly hint: string; readonly kind: "blocked_command"; readonly name: string }
    | { readonly kind: "empty" };

/** Local slash commands mapped onto `@pivia/protocol` {@link SessionCommand} operations. */
export type LocalSlashCommandName = "clear-queue" | "compact" | "name";

/** One row displayed in the slash command autocomplete popup. */
export interface SlashCommandRow {
    readonly argHint?: string | undefined;
    readonly description: null | string;
    readonly id: string;
    readonly name: string;
}

/** Validated image attachment staged for the next composer submission. */
export interface StagedImageAttachment {
    readonly byteLength: number;
    readonly id: AttachmentId;
    readonly image: SessionImageContent;
    readonly name: string;
}

/** Derive {@link ComposerRuntimePhase} from connection readiness and runtime state. */
export function toComposerRuntimePhase(
    connected: boolean,
    state: null | SessionState,
    unavailableReason: string,
): ComposerRuntimePhase {
    if (!connected || state === null) {
        return { kind: "unavailable", reason: unavailableReason };
    }
    return {
        isStreaming: state.isStreaming,
        kind: "ready",
        model: state.model,
        thinkingLevel: state.thinkingLevel,
    };
}
