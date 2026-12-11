//! Debug output must never leak credentials.

use pie_protocol::auth::{AuthLoginRequest, AuthLoginResponse};

#[test]
fn login_request_debug_redacts_the_password() {
    let request = AuthLoginRequest {
        password: "hunter2".to_owned(),
    };
    let debug = format!("{request:?}");
    assert!(debug.contains("<redacted>"));
    assert!(!debug.contains("hunter2"));
}

#[test]
fn login_response_debug_redacts_the_token() {
    let response: AuthLoginResponse =
        serde_json::from_value(serde_json::json!({ "authenticated": true, "token": "tok-secret" }))
            .expect("valid login response");
    let debug = format!("{response:?}");
    assert!(debug.contains("<redacted>"));
    assert!(!debug.contains("tok-secret"));
}
