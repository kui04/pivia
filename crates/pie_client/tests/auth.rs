//! Bearer token validation and the redaction of its `Debug` output.

use pie_client::{AuthToken, InvalidAuthToken};

const TOKEN: &str = "0123456789abcdefABCDEFGHijklMNOP_-";

/// The reason `raw` was rejected, or `Ok` when it was accepted.
fn rejection(raw: &str) -> Result<(), InvalidAuthToken> {
    AuthToken::parse(raw).map(|_| ())
}

#[test]
fn accepts_base64url_tokens() {
    let token = AuthToken::parse(TOKEN).expect("base64url token is accepted");
    assert_eq!(token.expose_secret(), TOKEN);
    assert_eq!(
        AuthToken::parse("a-b_C9").map(|t| t.expose_secret().to_owned()),
        Ok("a-b_C9".to_owned())
    );
}

#[test]
fn rejects_empty_and_other_alphabets() {
    assert_eq!(rejection(""), Err(InvalidAuthToken));
    assert_eq!(rejection("abc+def"), Err(InvalidAuthToken));
    assert_eq!(rejection("abc/def"), Err(InvalidAuthToken));
    assert_eq!(rejection("abc=def"), Err(InvalidAuthToken));
    assert_eq!(rejection("abc def"), Err(InvalidAuthToken));
    assert_eq!(rejection("tökén"), Err(InvalidAuthToken));
}

#[test]
fn debug_redacts_the_token() {
    let token = AuthToken::parse(TOKEN).expect("base64url token is accepted");
    let debug = format!("{token:?}");
    assert!(debug.contains("REDACTED"), "{debug}");
    assert!(!debug.contains(TOKEN), "{debug}");
}
