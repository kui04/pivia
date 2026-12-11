use std::error::Error;
use std::num::NonZeroU64;

use pie_client::{ClientError, ErrorKind};
use pie_protocol::ws::WsErrorCode;

#[test]
fn standard_messages_match_the_kind() {
    let cases: &[(ErrorKind, &str)] = &[
        (ErrorKind::Closed, "The client is closed."),
        (ErrorKind::Disconnected, "WebSocket disconnected."),
        (ErrorKind::NotConnected, "WebSocket is not connected."),
        (ErrorKind::NoHost, "No host address is configured."),
        (ErrorKind::Timeout, "Request timed out."),
        (
            ErrorKind::WsError {
                code: WsErrorCode::AlreadyAttached,
            },
            "The server rejected the request (already_attached).",
        ),
        (
            ErrorKind::WsError {
                code: WsErrorCode::NotFound,
            },
            "The server rejected the request (not_found).",
        ),
        (
            ErrorKind::HttpStatus {
                status: 409,
                retry_after_seconds: None,
            },
            "HTTP request failed with status 409.",
        ),
        (
            ErrorKind::HttpStatus {
                status: 429,
                retry_after_seconds: NonZeroU64::new(30),
            },
            "HTTP request failed with status 429.",
        ),
        (ErrorKind::Transport, "HTTP transport request failed."),
        (
            ErrorKind::Protocol,
            "The server returned an unexpected response.",
        ),
    ];
    for (kind, message) in cases {
        let error = ClientError::from(kind.clone());
        assert_eq!(error.to_string(), *message);
        assert_eq!(error.message(), *message);
        assert_eq!(error.kind(), kind);
    }
}

#[test]
fn a_server_message_replaces_the_standard_one() {
    let error = ClientError::with_message(
        ErrorKind::WsError {
            code: WsErrorCode::NotAttached,
        },
        "session is not attached",
    );
    assert_eq!(error.to_string(), "session is not attached");
    assert_eq!(error.message(), "session is not attached");
    assert_eq!(
        error.kind(),
        &ErrorKind::WsError {
            code: WsErrorCode::NotAttached
        }
    );
}

#[test]
fn the_error_is_a_std_error_and_send_sync() {
    fn assert_send_sync_static<T: Send + Sync + 'static>() {}

    assert_send_sync_static::<ClientError>();
    let boxed: Box<dyn Error> = Box::new(ClientError::new(ErrorKind::Timeout));
    assert_eq!(boxed.to_string(), "Request timed out.");
}
