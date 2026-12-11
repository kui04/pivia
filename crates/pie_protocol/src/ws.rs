//! Multiplexed `/ws` message unions.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::ids::{SessionEntriesVersion, SessionEntryId, SessionId, WsRequestId};
use crate::pi_sdk::{SessionEvent, SessionUiRequest};
use crate::session::{
    SessionCommand, SessionCommandResponse, SessionExtensionError, SessionSnapshot, SessionState,
    SessionTranscript, SessionUiResponse,
};
use crate::workspace::{CatalogSnapshot, SessionSummary};

/// Machine-readable failure classes returned in a `ws:error` frame.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WsErrorCode {
    /// The session is already attached to this socket.
    AlreadyAttached,
    /// The server failed on an internal error.
    InternalError,
    /// The frame is malformed or violates the contract.
    InvalidRequest,
    /// The command needs an attached session.
    NotAttached,
    /// The session or entry does not exist.
    NotFound,
    /// The runtime rejected the request.
    Rejected,
}

impl fmt::Display for WsErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let code = match self {
            Self::AlreadyAttached => "already_attached",
            Self::InternalError => "internal_error",
            Self::InvalidRequest => "invalid_request",
            Self::NotAttached => "not_attached",
            Self::NotFound => "not_found",
            Self::Rejected => "rejected",
        };
        f.write_str(code)
    }
}

#[expect(
    clippy::empty_enum_variants_with_brackets,
    reason = "an empty struct variant makes deny_unknown_fields reject extra keys"
)]
/// Every message a client may send on the multiplexed `/ws` socket.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", deny_unknown_fields)]
#[serde(rename_all_fields = "camelCase")]
pub enum WsClientMessage {
    /// One application-level heartbeat.
    #[serde(rename = "heartbeat")]
    Heartbeat {},
    /// Attach the socket to an existing session.
    #[serde(rename = "session:attach")]
    SessionAttach {
        /// Echo of the `entriesVersion` that carried the client's cached entries.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        entries_version: Option<SessionEntriesVersion>,
        /// Client correlation id.
        request_id: WsRequestId,
        /// Session to attach.
        session_id: SessionId,
        /// Resume after this entry id; an unknown id yields a full transcript.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        since: Option<SessionEntryId>,
    },
    /// Run one command on an attached session.
    #[serde(rename = "session:command")]
    SessionCommand {
        /// Command to run.
        command: SessionCommand,
        /// Client correlation id.
        request_id: WsRequestId,
        /// Attached session.
        session_id: SessionId,
    },
    /// Create a session and attach the socket to it.
    #[serde(rename = "session:create")]
    SessionCreate {
        /// Absolute directory the session runs in; it must exist.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        cwd: String,
        /// Client correlation id.
        request_id: WsRequestId,
    },
    /// Detach the socket from a session.
    #[serde(rename = "session:detach")]
    SessionDetach {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Session to detach.
        session_id: SessionId,
    },
    /// Answer one extension dialog.
    #[serde(rename = "session:ui-response")]
    SessionUiResponse {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Answer.
        response: SessionUiResponse,
        /// Session that owns the dialog.
        session_id: SessionId,
    },
}

#[expect(
    clippy::empty_enum_variants_with_brackets,
    reason = "an empty struct variant makes deny_unknown_fields reject extra keys"
)]
/// Every message the server may send on the multiplexed `/ws` socket.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", deny_unknown_fields)]
#[serde(rename_all_fields = "camelCase")]
pub enum WsServerMessage {
    /// One application-level heartbeat.
    #[serde(rename = "heartbeat")]
    Heartbeat {},
    /// A frame or request failed.
    #[serde(rename = "ws:error")]
    Error {
        /// Failure class.
        code: WsErrorCode,
        /// Human-readable detail.
        message: String,
        /// Request this error answers, when it answers one.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        request_id: Option<WsRequestId>,
    },
    /// The client replaces its whole catalog.
    #[serde(rename = "catalog:snapshot")]
    CatalogSnapshot {
        /// Catalog contents.
        snapshot: CatalogSnapshot,
    },
    /// One created or changed session.
    #[serde(rename = "catalog:upsert")]
    CatalogUpsert {
        /// Updated row.
        session: SessionSummary,
    },
    /// One deleted session.
    #[serde(rename = "catalog:remove")]
    CatalogRemove {
        /// Deleted session id.
        id: SessionId,
    },
    /// Reply to `session:attach`.
    #[serde(rename = "session:attached")]
    SessionAttached {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Current snapshot.
        snapshot: Box<SessionSnapshot>,
    },
    /// Result of `session:command`.
    #[serde(rename = "session:command-result")]
    SessionCommandResult {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Command outcome.
        result: SessionCommandResponse,
        /// Session the command ran on.
        session_id: SessionId,
    },
    /// Reply to `session:create`.
    #[serde(rename = "session:created")]
    SessionCreated {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Initial snapshot.
        snapshot: Box<SessionSnapshot>,
    },
    /// Reply to `session:detach`.
    #[serde(rename = "session:detached")]
    SessionDetached {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Detached session.
        session_id: SessionId,
    },
    /// Reply to `session:ui-response`.
    #[serde(rename = "session:ui-response-result")]
    SessionUiResponseResult {
        /// Client correlation id.
        request_id: WsRequestId,
        /// Session that owned the dialog.
        session_id: SessionId,
    },
    /// Full session snapshot.
    #[serde(rename = "session:snapshot")]
    SessionSnapshot {
        /// Session the snapshot describes.
        session_id: SessionId,
        /// Snapshot contents.
        snapshot: Box<SessionSnapshot>,
    },
    /// The runtime replaced the session file; the attachment moves to `next_session_id`.
    #[serde(rename = "session:replaced")]
    SessionReplaced {
        /// Session the runtime now holds.
        next_session_id: SessionId,
        /// Session that was replaced.
        session_id: SessionId,
    },
    /// A transcript slice.
    #[serde(rename = "session:transcript")]
    SessionTranscript {
        /// Session the transcript belongs to.
        session_id: SessionId,
        /// Slice contents.
        transcript: SessionTranscript,
    },
    /// Live state changed.
    #[serde(rename = "session:state")]
    SessionState {
        /// Session whose state changed.
        session_id: SessionId,
        /// New state.
        state: SessionState,
    },
    /// One SDK session event.
    #[serde(rename = "session:event")]
    SessionEvent {
        /// Event payload, carried verbatim.
        event: SessionEvent,
        /// Session that emitted the event.
        session_id: SessionId,
    },
    /// An extension asks the client for input.
    #[serde(rename = "session:ui-request")]
    SessionUiRequest {
        /// Request payload, carried verbatim.
        request: SessionUiRequest,
        /// Session that owns the dialog.
        session_id: SessionId,
    },
    /// An extension dialog no longer waits for an answer.
    #[serde(rename = "session:ui-resolved")]
    SessionUiResolved {
        /// Dialog id.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        id: String,
        /// Session that owned the dialog.
        session_id: SessionId,
    },
    /// An extension failed while handling an event.
    #[serde(rename = "session:extension-error")]
    SessionExtensionError {
        /// Failure details.
        error: SessionExtensionError,
        /// Session whose extension failed.
        session_id: SessionId,
    },
    /// The attachment ended and the socket stays open.
    #[serde(rename = "session:closed")]
    SessionClosed {
        /// Human-readable reason.
        message: String,
        /// Session that closed.
        session_id: SessionId,
    },
}
