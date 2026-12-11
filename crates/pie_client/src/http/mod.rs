//! Sans-IO HTTP request/response wire primitives, endpoint codecs, and async [`HttpClient`].

mod client;

use std::fmt;
use std::num::NonZeroU64;

#[doc(inline)]
pub use client::{HttpClient, HttpClientBuilder};
use pie_protocol::auth::{
    AuthLoginRequest, AuthLoginResponse, AuthLogoutResponse, AuthStatusResponse,
};
use pie_protocol::fs::DirectoryListResponse;
use pie_protocol::health::HealthResponse;
use pie_protocol::http::HttpErrorResponse;
use pie_protocol::ids::SessionId;
use pie_protocol::session::{
    SessionBranchRequest, SessionBranchResponse, SessionTranscript, SessionTranscriptQuery,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use url::Url;

use crate::{AuthToken, ClientError, ErrorKind, HostAddr};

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

/// Parses a single whole-second `Retry-After` header into a positive integer when present.
#[must_use]
pub fn parse_retry_after_seconds(response: &HttpResponse) -> Option<NonZeroU64> {
    let mut matches = response
        .headers
        .iter()
        .filter(|(key, _)| key.eq_ignore_ascii_case("Retry-After"))
        .map(|(_, value)| value.as_str());
    let raw = matches.next()?.trim();
    // Multiple `Retry-After` headers are ambiguous (and Fetch joins them with `, `), so reject.
    if matches.next().is_some() {
        return None;
    }
    if raw.is_empty() || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u64>().ok().and_then(NonZeroU64::new)
}

/// Extracts the protocol `{ message }` error envelope, falling back to status text or status code.
#[must_use]
pub fn parse_error_message(response: &HttpResponse) -> String {
    if !response.body.is_empty()
        && let Ok(parsed) = serde_json::from_str::<HttpErrorResponse>(&response.body)
        && !parsed.message.trim().is_empty()
    {
        return parsed.message;
    }
    if let Some(status_text) = response
        .status_text
        .as_deref()
        .filter(|text| !text.trim().is_empty())
    {
        return status_text.to_owned();
    }
    ErrorKind::HttpStatus {
        status: response.status,
        retry_after_seconds: None,
    }
    .to_string()
}

/// Maps an [`HttpResponse`] to an [`ErrorKind::HttpStatus`] [`ClientError`].
#[must_use]
pub fn decode_error_response(response: &HttpResponse) -> ClientError {
    let message = parse_error_message(response);
    let retry_after_seconds = (response.status == 429)
        .then(|| parse_retry_after_seconds(response))
        .flatten();
    ClientError::with_message(
        ErrorKind::HttpStatus {
            status: response.status,
            retry_after_seconds,
        },
        message,
    )
}

/// Decodes a protocol JSON body, or maps non-`2xx` and malformed responses to [`ClientError`].
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] when `response` is outside `2xx`, or [`ErrorKind::Protocol`]
/// when a `2xx` response does not have `expected_status` or its body does not deserialize as `T`.
pub fn decode_json_response<T: DeserializeOwned>(
    method: HttpMethod,
    path: &str,
    expected_status: u16,
    response: &HttpResponse,
) -> Result<T, ClientError> {
    if !response.is_success() {
        return Err(decode_error_response(response));
    }
    if response.status != expected_status {
        return Err(ClientError::with_message(
            ErrorKind::Protocol,
            format!("{method} {path} returned a response that does not match the Pie protocol."),
        ));
    }
    let Ok(parsed) = serde_json::from_str::<T>(&response.body) else {
        return Err(ClientError::with_message(
            ErrorKind::Protocol,
            format!("{method} {path} returned a response that does not match the Pie protocol."),
        ));
    };
    Ok(parsed)
}

fn endpoint_url(host: &HostAddr, segments: &[&str], query: &[(&str, &str)]) -> String {
    let mut url =
        Url::parse(host.http_base_url()).expect("HostAddr always holds a valid HTTP base URL");
    url.path_segments_mut()
        .expect("HostAddr always holds a hierarchical HTTP base URL")
        .pop_if_empty()
        .extend(segments);
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (key, value) in query {
            pairs.append_pair(key, value);
        }
    }
    url.into()
}

fn build_request(
    method: HttpMethod,
    url: String,
    bearer_token: Option<&AuthToken>,
    body: Option<String>,
) -> HttpRequest {
    let mut headers = Vec::with_capacity(if body.is_some() { 2 } else { 1 });
    headers.push(("Accept".to_owned(), "application/json".to_owned()));
    if body.is_some() {
        headers.push(("Content-Type".to_owned(), "application/json".to_owned()));
    }
    HttpRequest {
        method,
        url,
        headers,
        bearer_token: bearer_token.cloned(),
        body,
    }
}

fn serialize_body<T: Serialize>(body: &T) -> String {
    serde_json::to_string(body).expect("protocol request bodies always serialize")
}

/// Builds `GET /api/health`.
#[must_use]
pub fn build_health_request(host: &HostAddr) -> HttpRequest {
    build_request(
        HttpMethod::Get,
        endpoint_url(host, &["api", "health"], &[]),
        None,
        None,
    )
}

/// Decodes the `200` response of `GET /api/health`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_health_response(response: &HttpResponse) -> Result<HealthResponse, ClientError> {
    decode_json_response(HttpMethod::Get, "/api/health", 200, response)
}

/// Builds `GET /api/auth/status`, sending `token` only when explicitly provided.
#[must_use]
pub fn build_auth_status_request(host: &HostAddr, token: Option<&AuthToken>) -> HttpRequest {
    build_request(
        HttpMethod::Get,
        endpoint_url(host, &["api", "auth", "status"], &[]),
        token,
        None,
    )
}

/// Decodes the `200` response of `GET /api/auth/status`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_auth_status_response(
    response: &HttpResponse,
) -> Result<AuthStatusResponse, ClientError> {
    decode_json_response(HttpMethod::Get, "/api/auth/status", 200, response)
}

/// Builds `POST /api/auth` with the JSON login payload.
#[must_use]
pub fn build_login_request(host: &HostAddr, body: &AuthLoginRequest) -> HttpRequest {
    build_request(
        HttpMethod::Post,
        endpoint_url(host, &["api", "auth"], &[]),
        None,
        Some(serialize_body(body)),
    )
}

/// Decodes the `200` response of `POST /api/auth`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_login_response(response: &HttpResponse) -> Result<AuthLoginResponse, ClientError> {
    decode_json_response(HttpMethod::Post, "/api/auth", 200, response)
}

/// Builds `POST /api/auth/logout`, sending `token` only when explicitly provided.
#[must_use]
pub fn build_logout_request(host: &HostAddr, token: Option<&AuthToken>) -> HttpRequest {
    build_request(
        HttpMethod::Post,
        endpoint_url(host, &["api", "auth", "logout"], &[]),
        token,
        None,
    )
}

/// Decodes the `200` response of `POST /api/auth/logout`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_logout_response(response: &HttpResponse) -> Result<AuthLogoutResponse, ClientError> {
    decode_json_response(HttpMethod::Post, "/api/auth/logout", 200, response)
}

/// Builds `GET /api/fs/directories` with an optional `path` query parameter.
#[must_use]
pub fn build_list_directories_request(
    host: &HostAddr,
    token: Option<&AuthToken>,
    path: Option<&str>,
) -> HttpRequest {
    let pair = path.map(|value| [("path", value)]);
    let query = pair.as_ref().map_or(&[][..], <[(&str, &str); 1]>::as_slice);
    build_request(
        HttpMethod::Get,
        endpoint_url(host, &["api", "fs", "directories"], query),
        token,
        None,
    )
}

/// Decodes the `200` response of `GET /api/fs/directories`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_list_directories_response(
    response: &HttpResponse,
) -> Result<DirectoryListResponse, ClientError> {
    decode_json_response(HttpMethod::Get, "/api/fs/directories", 200, response)
}

/// Builds `GET /api/sessions/:id/transcript` with optional resume query parameters.
#[must_use]
pub fn build_get_transcript_request(
    host: &HostAddr,
    token: Option<&AuthToken>,
    session_id: &SessionId,
    query: Option<&SessionTranscriptQuery>,
) -> HttpRequest {
    let mut pairs = Vec::with_capacity(2);
    if let Some(query) = query {
        if let Some(entries_version) = &query.entries_version {
            pairs.push(("entriesVersion", entries_version.as_str()));
        }
        if let Some(since) = &query.since {
            pairs.push(("since", since.as_str()));
        }
    }
    build_request(
        HttpMethod::Get,
        endpoint_url(
            host,
            &["api", "sessions", session_id.as_str(), "transcript"],
            &pairs,
        ),
        token,
        None,
    )
}

/// Decodes the `200` response of `GET /api/sessions/:id/transcript`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_get_transcript_response(
    response: &HttpResponse,
) -> Result<SessionTranscript, ClientError> {
    decode_json_response(
        HttpMethod::Get,
        "/api/sessions/:id/transcript",
        200,
        response,
    )
}

/// Builds `POST /api/sessions/:id/branch` with the JSON branch payload.
#[must_use]
pub fn build_branch_session_request(
    host: &HostAddr,
    token: Option<&AuthToken>,
    session_id: &SessionId,
    body: &SessionBranchRequest,
) -> HttpRequest {
    build_request(
        HttpMethod::Post,
        endpoint_url(
            host,
            &["api", "sessions", session_id.as_str(), "branch"],
            &[],
        ),
        token,
        Some(serialize_body(body)),
    )
}

/// Decodes the `201` response of `POST /api/sessions/:id/branch`.
///
/// # Errors
///
/// Returns [`ErrorKind::HttpStatus`] or [`ErrorKind::Protocol`] on error or schema mismatch.
pub fn decode_branch_session_response(
    response: &HttpResponse,
) -> Result<SessionBranchResponse, ClientError> {
    decode_json_response(HttpMethod::Post, "/api/sessions/:id/branch", 201, response)
}

#[cfg(test)]
mod tests {
    use super::endpoint_url;
    use crate::HostAddr;

    #[test]
    fn endpoint_url_percent_encodes_segments_and_normalizes_trailing_slashes() {
        let host = HostAddr::parse("https://pie.example.com/sub/").expect("valid host");
        let url = endpoint_url(&host, &["api", "sessions", "a b/c", "transcript"], &[]);
        assert_eq!(
            url,
            "https://pie.example.com/sub/api/sessions/a%20b%2Fc/transcript"
        );
    }
}
