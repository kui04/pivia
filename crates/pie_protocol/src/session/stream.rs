//! Session snapshot payloads.

use serde::{Deserialize, Serialize};

use super::config::SessionConfig;
use super::state::SessionState;
use super::transcript::SessionTranscript;
use super::ui::SessionUiState;
use crate::ids::SessionId;
use crate::pi_sdk::{SessionLiveMessage, SessionUiDialogRequest};

/// Extension failure reported to clients without its stack.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionExtensionError {
    /// Failure text.
    pub error: String,
    /// Event that raised the failure.
    pub event: String,
    /// Path of the extension that failed.
    pub extension_path: String,
}

/// Everything a connected client needs to render the session body.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionSnapshot {
    /// Runtime models, skills, and slash commands offered by this session.
    pub config: SessionConfig,
    /// Partial assistant reply of a run that is still streaming, or `null` when idle.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub live_message: Option<SessionLiveMessage>,
    /// Extension dialogs that still wait for an answer.
    pub pending_ui_requests: Vec<SessionUiDialogRequest>,
    /// Session this snapshot describes.
    pub session_id: SessionId,
    /// Live runtime state.
    pub state: SessionState,
    /// Transcript slice.
    pub transcript: SessionTranscript,
    /// Extension chrome that survives a reconnect.
    pub ui: SessionUiState,
}
