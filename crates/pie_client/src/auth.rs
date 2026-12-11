//! Bearer token handling shared by the HTTP and WebSocket transports.

use secrecy::{ExposeSecret, SecretString};
use thiserror::Error;

/// Error produced when a token leaves the accepted alphabet.
///
/// The web client drops such a stored token silently; the message serves diagnostics only.
#[derive(Clone, Copy, Debug, Error, Eq, PartialEq)]
#[error("auth token must be non-empty and use only base64url characters")]
pub struct InvalidAuthToken;

/// Bearer token that the server issued.
///
/// The token accepts only the base64url alphabet because it travels as a `Sec-WebSocket-Protocol`
/// value, which RFC 9110 section 5.6.2 restricts to HTTP header token characters. The type has no
/// `Display`, so a log line cannot print the token; `Debug` redacts it.
#[derive(Clone, Debug)]
pub struct AuthToken(SecretString);

impl AuthToken {
    /// Validates `raw` and wraps it as the token.
    ///
    /// # Errors
    ///
    /// Returns [`InvalidAuthToken`] when `raw` is empty or contains a character outside `A-Z`,
    /// `a-z`, `0-9`, `_`, and `-`.
    pub fn parse(raw: impl AsRef<str>) -> Result<Self, InvalidAuthToken> {
        let raw = raw.as_ref();
        if raw.is_empty() || !raw.bytes().all(is_token_byte) {
            return Err(InvalidAuthToken);
        }
        Ok(Self(SecretString::from(raw.to_owned())))
    }

    /// The token text, for the `Authorization` header and the `Sec-WebSocket-Protocol` list.
    #[must_use]
    pub fn expose_secret(&self) -> &str {
        self.0.expose_secret()
    }
}

/// Whether the byte is one of `A-Z`, `a-z`, `0-9`, `_`, `-`.
const fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
}
