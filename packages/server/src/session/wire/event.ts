import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { SessionEvent } from "@pivia/protocol";

/** One `session:event` payload, whose shape is the Pi JSON event. */
type MessageUpdate = Extract<SessionEvent, { type: "message_update" }>;

/**
 * Project one SDK session event onto the wire event, or return `null` when another message already
 * carries it: the transcript carries `entry_appended`, the state carries `queue_update` and
 * `thinking_level_changed`, and the catalog carries `session_info_changed`.
 */
export function toSessionEvent(event: AgentSessionEvent): null | SessionEvent {
    switch (event.type) {
        case "entry_appended":
        case "queue_update":
        case "session_info_changed":
        case "thinking_level_changed":
            return null;
        case "message_update":
            return toMessageUpdate(event);
        default:
            return event;
    }
}

/** Remove the partial message from one streaming update. */
function toJsonAssistantMessageEvent(event: AssistantMessageEvent): MessageUpdate["assistantMessageEvent"] {
    if (event.type === "toolcall_start") {
        const toolCall = event.partial.content[event.contentIndex];
        if (toolCall?.type !== "toolCall") {
            throw new Error(`The tool call at index ${String(event.contentIndex)} is missing.`);
        }
        // The partial reply is what the wire leaves out; naming it is only how it is dropped.
        const { partial: _partial, ...delta } = event;
        return { ...delta, id: toolCall.id, toolName: toolCall.name };
    }
    // `done` and `error` are the only updates that carry no partial message.
    if (!("partial" in event)) {
        return event;
    }
    const { partial: _partial, ...delta } = event;
    return delta;
}

/**
 * Rebuild the streaming update in the JSON shape every Pi consumer receives.
 *
 * Pi sends the whole partial message with every delta when it runs in process, and the JSON mode
 * strips it: the client builds the reply from `message_start`, the deltas, and `message_end`, so
 * repeating the partial message per token would grow each frame with the reply itself. The tool
 * call that a `toolcall_start` begins is not in the delta, so its id and name are added back.
 */
function toMessageUpdate(event: Extract<AgentSessionEvent, { type: "message_update" }>): MessageUpdate {
    if (event.message.role !== "assistant") {
        throw new Error("A message update must carry an assistant message.");
    }
    return {
        assistantMessageEvent: toJsonAssistantMessageEvent(event.assistantMessageEvent),
        type: "message_update",
        usage: event.message.usage,
    };
}
