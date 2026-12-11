//! Authentication endpoint payloads.

use std::fmt::{self, Formatter};

use serde::{Deserialize, Serialize};

use crate::BoolLiteral;

/// Response payload returned by `GET /api/auth/status`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AuthStatusResponse {
    /// Whether the request carries a valid session token.
    pub authenticated: bool,
    /// True when the server requires a password before it serves other endpoints.
    pub auth_required: bool,
}

/// Request payload accepted by `POST /api/auth`.
#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AuthLoginRequest {
    /// Server password.
    #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
    pub password: String,
}

impl fmt::Debug for AuthLoginRequest {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        f.debug_struct("AuthLoginRequest")
            .field("password", &"<redacted>")
            .finish()
    }
}

/// Response payload returned by `POST /api/auth` on success.
#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AuthLoginResponse {
    /// Always `true`; the type rejects `false`.
    pub authenticated: BoolLiteral<true>,
    /// Session token issued by the server.
    #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
    pub token: String,
}

impl fmt::Debug for AuthLoginResponse {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        f.debug_struct("AuthLoginResponse")
            .field("authenticated", &self.authenticated)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// Response payload returned by `POST /api/auth/logout`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AuthLogoutResponse {
    /// Always `false`; the type rejects `true`.
    pub authenticated: BoolLiteral<false>,
}
