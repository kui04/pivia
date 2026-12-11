//! Live session state payloads.

use serde::{Deserialize, Serialize};

use crate::pi_sdk::ContextUsage;

/// Public model identity sent to clients; never carries credentials or host URLs.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionModelInfo {
    /// Context window size in tokens.
    pub context_window: u64,
    /// Model id within its provider.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Provider id.
    pub provider: String,
    /// Whether the model supports reasoning.
    pub reasoning: bool,
}

/// Reasoning depth supported by the selected model.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionThinkingLevel {
    /// Reasoning disabled.
    Off,
    /// Minimal reasoning.
    Minimal,
    /// Low reasoning.
    Low,
    /// Medium reasoning.
    Medium,
    /// High reasoning.
    High,
    /// Extra-high reasoning.
    Xhigh,
    /// Maximum reasoning.
    Max,
}

/// How queued messages are delivered once the agent reaches an idle point.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionQueueMode {
    /// Deliver every queued message.
    All,
    /// Deliver one message at a time.
    OneAtATime,
}

/// Live state of one open session runtime.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionState {
    /// Whether automatic compaction is enabled.
    pub auto_compaction_enabled: bool,
    /// Estimated context usage, or `null` when the SDK has no estimate yet.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub context_usage: Option<ContextUsage>,
    /// Queued follow-up messages in delivery order.
    pub follow_up_messages: Vec<String>,
    /// How queued follow-up messages are delivered.
    pub follow_up_mode: SessionQueueMode,
    /// Whether a compaction is running.
    pub is_compacting: bool,
    /// Whether the agent is streaming.
    pub is_streaming: bool,
    /// Selected model, or `null` when the session has none.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub model: Option<SessionModelInfo>,
    /// Queued steering messages in delivery order.
    pub steering_messages: Vec<String>,
    /// How queued steering messages are delivered.
    pub steering_mode: SessionQueueMode,
    /// Reasoning depth.
    pub thinking_level: SessionThinkingLevel,
}
