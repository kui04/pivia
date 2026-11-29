import type { QueueMode, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type {
    ContextUsage,
    JsonAgentSessionEvent,
    ModelInfo,
    RpcExtensionUIRequest,
    RpcSessionState,
    SessionEntry,
    SessionInfo,
} from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";

import { describe, expectTypeOf, it } from "vitest";

import type { SessionId, SessionIdSchema } from "./ids.ts";
import type {
    ContextUsageSchema,
    SessionModelInfo,
    SessionModelInfoSchema,
    SessionQueueModeSchema,
    SessionState,
    SessionStateSchema,
    SessionThinkingLevelSchema,
} from "./state.ts";
import type { SessionEvent } from "./stream.ts";
import type { SessionEntryId, SessionTranscript, SessionTranscriptSchema } from "./transcript.ts";
import type { SessionUiDialogRequest } from "./ui.ts";

type ContextUsageFromSchema = Static<typeof ContextUsageSchema>;
type SessionIdFromSchema = Static<typeof SessionIdSchema>;
type SessionModelInfoFromSchema = Static<typeof SessionModelInfoSchema>;
type SessionQueueModeFromSchema = Static<typeof SessionQueueModeSchema>;
type SessionStateFromSchema = Static<typeof SessionStateSchema>;
type SessionThinkingLevelFromSchema = Static<typeof SessionThinkingLevelSchema>;
type SessionTranscriptFromSchema = Static<typeof SessionTranscriptSchema>;

describe("session protocol types", () => {
    it("keeps session ids assignable to the SDK session id", () => {
        expectTypeOf<SessionIdFromSchema>().toExtend<SessionInfo["id"]>();
        expectTypeOf<SessionId>().toExtend<SessionInfo["id"]>();
    });

    it("carries transcript entries as SDK entry values", () => {
        type InlineEntries = Extract<SessionTranscriptFromSchema["entries"], { mode: "inline" }>;
        expectTypeOf<InlineEntries["data"][number]>().toExtend<SessionEntry>();
        expectTypeOf<SessionTranscript>().toExtend<SessionTranscriptFromSchema>();
        expectTypeOf<SessionTranscriptFromSchema>().toExtend<SessionTranscript>();
        expectTypeOf<SessionEntryId>().toExtend<SessionEntry["id"]>();
    });

    it("keeps the live state schema and its SDK-derived type identical field by field", () => {
        expectTypeOf<SessionStateFromSchema>().toExtend<SessionState>();
        expectTypeOf<SessionState>().toExtend<SessionStateFromSchema>();
        expectTypeOf<SessionStateFromSchema>().toExtend<
            Pick<
                RpcSessionState,
                | "autoCompactionEnabled"
                | "followUpMode"
                | "isCompacting"
                | "isStreaming"
                | "steeringMode"
                | "thinkingLevel"
            >
        >();
    });

    it("carries model identity as the SDK model subset", () => {
        expectTypeOf<SessionModelInfoFromSchema>().toExtend<SessionModelInfo>();
        expectTypeOf<SessionModelInfo>().toExtend<SessionModelInfoFromSchema>();
        expectTypeOf<SessionModelInfo>().toExtend<ModelInfo>();
        expectTypeOf<SessionModelInfo>().toExtend<Pick<Model<Api>, "name">>();
    });

    it("carries thinking levels and queue modes as the SDK literals", () => {
        expectTypeOf<SessionThinkingLevelFromSchema>().toExtend<ThinkingLevel>();
        expectTypeOf<ThinkingLevel>().toExtend<SessionThinkingLevelFromSchema>();
        expectTypeOf<SessionQueueModeFromSchema>().toExtend<QueueMode>();
        expectTypeOf<QueueMode>().toExtend<SessionQueueModeFromSchema>();
    });

    it("carries context usage as the SDK type", () => {
        expectTypeOf<ContextUsageFromSchema>().toExtend<ContextUsage>();
        expectTypeOf<ContextUsage>().toExtend<ContextUsageFromSchema>();
    });

    it("keeps the event lane free of events that other messages carry", () => {
        expectTypeOf<SessionEvent>().toExtend<JsonAgentSessionEvent>();
        expectTypeOf<Extract<SessionEvent, { type: "entry_appended" }>>().toEqualTypeOf<never>();
        expectTypeOf<Extract<SessionEvent, { type: "queue_update" }>>().toEqualTypeOf<never>();
        expectTypeOf<Extract<SessionEvent, { type: "session_info_changed" }>>().toEqualTypeOf<never>();
        expectTypeOf<Extract<SessionEvent, { type: "thinking_level_changed" }>>().toEqualTypeOf<never>();
        expectTypeOf<Extract<JsonAgentSessionEvent, { type: "message_end" }>>().toExtend<SessionEvent>();
        expectTypeOf<Extract<JsonAgentSessionEvent, { type: "compaction_end" }>>().toExtend<SessionEvent>();
    });

    it("keeps only answerable dialogs in the pending request set", () => {
        expectTypeOf<SessionUiDialogRequest>().toExtend<RpcExtensionUIRequest>();
        expectTypeOf<SessionUiDialogRequest["method"]>().toEqualTypeOf<"confirm" | "editor" | "input" | "select">();
    });
});
