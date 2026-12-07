import type { SessionAttachmentState, SessionTranscriptState } from "../../store";

/** Input snapshot needed to derive the transcript stage state inside {@link SessionPanel}. */
export interface SessionPanelStageInput {
    readonly attachment: SessionAttachmentState;
    readonly hasLiveStream: boolean;
    readonly transcript: SessionTranscriptState;
}

/** Mutually exclusive stage views rendered above the composer band. */
export type SessionPanelStageView =
    | { readonly closed: boolean; readonly kind: "terminalError"; readonly message: string }
    | { readonly kind: "empty" }
    | { readonly kind: "loading" }
    | { readonly kind: "syncError"; readonly message: string }
    | { readonly kind: "transcript"; readonly syncError: null | string };

/**
 * Derive what the stage above the composer renders for one attached or cached session.
 *
 * Cached entries keep the transcript visible even while attaching or if a background fetch errors,
 * falling back to a full-stage loading or error view only when no entries are available yet.
 */
export function selectSessionPanelStageView({
    attachment,
    hasLiveStream,
    transcript,
}: SessionPanelStageInput): SessionPanelStageView {
    if (transcript.kind === "empty") {
        if (hasLiveStream) {
            return { kind: "transcript", syncError: null };
        }
        switch (attachment.kind) {
            case "attached":
                return { kind: "empty" };
            case "attaching":
            case "hydrating":
                return { kind: "loading" };
            case "closed":
                return { closed: true, kind: "terminalError", message: attachment.message };
            case "error":
                return { closed: false, kind: "terminalError", message: attachment.message };
        }
    }

    const syncError =
        transcript.sync.kind === "error"
            ? transcript.sync.message
            : attachment.kind === "error"
              ? attachment.message
              : null;

    if (transcript.entries.length > 0 || hasLiveStream) {
        return { kind: "transcript", syncError };
    }

    if (transcript.sync.kind === "error") {
        return { kind: "syncError", message: transcript.sync.message };
    }

    switch (attachment.kind) {
        case "attached":
            return { kind: "empty" };
        case "attaching":
        case "hydrating":
            return { kind: "loading" };
        case "closed":
            return { closed: true, kind: "terminalError", message: attachment.message };
        case "error":
            return { closed: false, kind: "terminalError", message: attachment.message };
    }
}
