//! The error type that every `PieClient` call can fail with.

use std::fmt;

use pie_protocol::ws::WsErrorCode;

/// Why a client call failed; match on it to decide what to do next.
///
/// The list can grow; match with a wildcard arm in other crates.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ErrorKind {
    /// The client shut down, or the host dropped its last handle; nothing will succeed after.
    Closed,
    /// The websocket connection went away before the call could finish.
    Disconnected,
    /// The call needs an open websocket connection, and there is none.
    NotConnected,
    /// No answer arrived within the request timeout.
    Timeout,
    /// The server rejected the call with a `ws:error` frame.
    WsError {
        /// Failure class reported by the server.
        code: WsErrorCode,
    },
    /// An HTTP endpoint answered with a status outside `2xx`.
    HttpStatus {
        /// Status code of the answer.
        status: u16,
    },
}

impl fmt::Display for ErrorKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let reason = match self {
            Self::Closed => "The client is closed.",
            Self::Disconnected => "WebSocket disconnected.",
            Self::NotConnected => "WebSocket is not connected.",
            Self::Timeout => "Request timed out.",
            Self::WsError { code } => {
                return write!(f, "The server rejected the request ({code}).");
            }
            Self::HttpStatus { status } => {
                return write!(f, "HTTP request failed with status {status}.");
            }
        };
        f.write_str(reason)
    }
}

/// A failed call on a `PieClient`.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("{message}")]
pub struct ClientError {
    kind: ErrorKind,
    message: String,
}

impl ClientError {
    /// The failure `kind` with its standard message.
    #[must_use]
    pub fn new(kind: ErrorKind) -> Self {
        let message = kind.to_string();
        Self { kind, message }
    }

    /// The failure `kind` with the `message` that the server sent.
    #[must_use]
    pub fn with_message(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    /// Failure class; match on it to decide what to do next.
    #[must_use]
    pub fn kind(&self) -> &ErrorKind {
        &self.kind
    }

    /// Human-readable detail, from the server when the server sent one.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl From<ErrorKind> for ClientError {
    fn from(kind: ErrorKind) -> Self {
        Self::new(kind)
    }
}
