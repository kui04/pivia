use std::error::Error;

use pie_client::{ClientError, ErrorKind};
use pie_protocol::ws::WsErrorCode;

#[test]
fn standard_messages_match_the_kind() {
    let cases: &[(ErrorKind, &str)] = &[
        (ErrorKind::Closed, "The client is closed."),
        (ErrorKind::Disconnected, "WebSocket disconnected."),
        (ErrorKind::NotConnected, "WebSocket is not connected."),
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
            ErrorKind::HttpStatus { status: 409 },
            "HTTP request failed with status 409.",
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
fn the_error_is_a_std_error() {
    let boxed: Box<dyn Error> = Box::new(ClientError::new(ErrorKind::Timeout));
    assert_eq!(boxed.to_string(), "Request timed out.");
}
