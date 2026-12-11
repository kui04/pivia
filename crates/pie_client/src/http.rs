//! Sans-IO HTTP request/response wire primitives, endpoint codecs, and async [`HttpClient`].

mod client;
mod codec;

use std::fmt;

#[doc(inline)]
pub use client::{HttpClient, HttpClientBuilder};
#[doc(inline)]
pub use codec::{
    build_auth_status_request, build_branch_session_request, build_get_transcript_request,
    build_health_request, build_list_directories_request, build_login_request,
    build_logout_request, decode_auth_status_response, decode_branch_session_response,
    decode_error_response, decode_get_transcript_response, decode_health_response,
    decode_json_response, decode_list_directories_response, decode_login_response,
    decode_logout_response, parse_error_message, parse_retry_after_seconds,
};

use crate::AuthToken;

/// HTTP method supported by the Pie protocol.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum HttpMethod {
    /// `DELETE` request.
    Delete,
    /// `GET` request.
    Get,
    /// `PATCH` request.
    Patch,
    /// `POST` request.
    Post,
    /// `PUT` request.
    Put,
}

impl HttpMethod {
    /// Canonical uppercase HTTP verb.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Delete => "DELETE",
            Self::Get => "GET",
            Self::Patch => "PATCH",
            Self::Post => "POST",
            Self::Put => "PUT",
        }
    }
}

impl fmt::Display for HttpMethod {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Whether `name` names a header whose value may carry credentials.
fn is_sensitive_header(name: &str) -> bool {
    name.eq_ignore_ascii_case("authorization")
        || name.eq_ignore_ascii_case("proxy-authorization")
        || name.eq_ignore_ascii_case("cookie")
        || name.eq_ignore_ascii_case("set-cookie")
}

/// Debug helper that redacts sensitive header values.
struct RedactedHeaders<'a>(&'a [(String, String)]);

impl fmt::Debug for RedactedHeaders<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut list = f.debug_list();
        for (name, value) in self.0 {
            if is_sensitive_header(name) {
                list.entry(&(name, "[REDACTED]"));
            } else {
                list.entry(&(name, value));
            }
        }
        list.finish()
    }
}

/// Outgoing HTTP request produced by the sans-io codec for a platform transport to execute.
///
/// The bearer token travels in [`Self::bearer_token`] and `Debug` redacts sensitive headers and
/// the request body so credentials (such as login passwords) never appear in logs.
#[derive(Clone)]
pub struct HttpRequest {
    /// HTTP verb.
    pub method: HttpMethod,
    /// Fully resolved target URL, including any query string.
    pub url: String,
    /// Non-secret headers (for example `Accept` and `Content-Type`).
    pub headers: Vec<(String, String)>,
    /// Optional bearer token sent as `Authorization: Bearer <token>`.
    pub bearer_token: Option<AuthToken>,
    /// Optional UTF-8 JSON body.
    pub body: Option<String>,
}

impl fmt::Debug for HttpRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let body = self
            .body
            .as_ref()
            .map(|text| format!("<{} bytes REDACTED>", text.len()));
        f.debug_struct("HttpRequest")
            .field("method", &self.method)
            .field("url", &self.url)
            .field("headers", &RedactedHeaders(&self.headers))
            .field("bearer_token", &self.bearer_token)
            .field("body", &body)
            .finish()
    }
}

/// Raw HTTP response returned by a platform transport.
///
/// `Debug` redacts sensitive headers and the response body so issued auth tokens never appear in
/// logs.
#[derive(Clone, Eq, PartialEq)]
pub struct HttpResponse {
    /// HTTP status code (for example `200`, `401`, `429`).
    pub status: u16,
    /// Optional HTTP reason phrase from the transport (for example `"Bad Gateway"`).
    pub status_text: Option<String>,
    /// Response headers as `(name, value)` pairs.
    pub headers: Vec<(String, String)>,
    /// Raw UTF-8 response body text (empty when there is no body).
    pub body: String,
}

impl fmt::Debug for HttpResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpResponse")
            .field("status", &self.status)
            .field("status_text", &self.status_text)
            .field("headers", &RedactedHeaders(&self.headers))
            .field("body", &format!("<{} bytes REDACTED>", self.body.len()))
            .finish()
    }
}

impl HttpResponse {
    /// Whether the status code is in the `2xx` success range.
    #[must_use]
    pub const fn is_success(&self) -> bool {
        self.status >= 200 && self.status < 300
    }

    /// First header value matching `name` ASCII case-insensitively.
    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}
