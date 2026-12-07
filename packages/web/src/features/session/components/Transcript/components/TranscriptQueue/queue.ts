import type { SessionState } from "@pivia/protocol";

/** Single queued steering or follow-up prompt ready for rendering. */
export interface QueuedEntry {
    readonly kind: QueueKind;
    readonly label: string;
    readonly text: string;
}

/** Queued delivery lane displayed in the transcript queue section. */
export type QueueKind = "followUp" | "steering";

/** Queued prompt slices read from {@link SessionState}. */
export type TranscriptQueuedMessages = Pick<SessionState, "followUpMessages" | "steeringMessages">;

const QUEUE_SECTIONS: readonly {
    readonly key: keyof TranscriptQueuedMessages;
    readonly kind: QueueKind;
    readonly label: string;
}[] = [
    { key: "steeringMessages", kind: "steering", label: "Steering" },
    { key: "followUpMessages", kind: "followUp", label: "Follow-up" },
];

/** Collect non-blank queued prompts in delivery order (`steeringMessages` before `followUpMessages`). */
export function collectQueuedEntries(queue: TranscriptQueuedMessages): readonly QueuedEntry[] {
    const entries: QueuedEntry[] = [];
    for (const section of QUEUE_SECTIONS) {
        for (const raw of queue[section.key]) {
            if (raw.trim() !== "") {
                entries.push({ kind: section.kind, label: section.label, text: raw });
            }
        }
    }
    return entries;
}
