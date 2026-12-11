//! Workspace catalog row payloads.

use serde::{Deserialize, Serialize};

use crate::ids::SessionId;

/// Lifecycle state of one session runtime.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionRuntimeState {
    /// The runtime is opening the session.
    Starting,
    /// The runtime waits for input.
    Idle,
    /// The agent is streaming a turn.
    Streaming,
    /// The runtime is compacting the session.
    Compacting,
    /// The runtime is shutting down.
    Closing,
}

/// Summary of one session, merged from disk discovery and any live runtime.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionSummary {
    /// Attached WebSocket clients; zero while a detached runtime finishes a run in the background.
    pub attached_clients: u32,
    /// Unix epoch milliseconds.
    pub created_at_ms: i64,
    /// Working directory the session was started in.
    pub cwd: String,
    /// First user message, used as the list entry preview.
    pub first_message: String,
    /// Session identifier.
    pub id: SessionId,
    /// Latest display name set by the user, or `null` when the session has no name.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub name: Option<String>,
    /// Lifecycle state of the runtime that serves this session.
    pub runtime_state: SessionRuntimeState,
}
