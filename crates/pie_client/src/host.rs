//! Host address normalization shared by the HTTP and WebSocket transports.

use pie_protocol::WS_PATH;
use thiserror::Error;
use url::Url;

/// Why a host address was rejected.
///
/// `Display` of each variant is the user-facing reason.
#[derive(Debug, Error, Eq, PartialEq)]
pub enum HostError {
    /// The address is empty or only whitespace.
    #[error("Host address is required.")]
    Empty,
    /// The address has no `http://` or `https://` scheme.
    #[error("Host address must start with http:// or https://.")]
    InvalidScheme,
    /// The address is not a valid URL.
    #[error("Invalid host address.")]
    Malformed,
    /// The address carries a username or a password.
    #[error("Host address must not include credentials.")]
    Credentials,
    /// The address carries a query string or a fragment.
    #[error("Host address must not include query parameters or fragments.")]
    QueryOrFragment,
    /// The address has no hostname.
    #[error("Host address must include a hostname.")]
    MissingHostname,
}

/// Address of a pie server, normalized into HTTP and WebSocket base URLs.
///
/// A value always has an explicit `http` or `https` scheme, an optional base path without a
/// trailing slash, and no credentials, query, or fragment. The scheme is never inferred: the UI
/// pre-fills it, so a stored address always says whether the server is reached over TLS.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HostAddr {
    http_base_url: String,
    ws_url: String,
}

impl HostAddr {
    /// Parses and normalizes a user-entered address.
    ///
    /// # Errors
    ///
    /// Returns the [`HostError`] that names the first rejected part of the address. An address
    /// without a scheme fails with [`HostError::InvalidScheme`], even when its host is loopback.
    pub fn parse(raw: impl AsRef<str>) -> Result<Self, HostError> {
        let trimmed = raw.as_ref().trim();
        if trimmed.is_empty() {
            return Err(HostError::Empty);
        }
        if !trimmed.contains("://") {
            return Err(HostError::InvalidScheme);
        }
        // The parser's reason is not user-facing text, so every parse failure reports one
        // fixed reason.
        let Ok(url) = Url::parse(trimmed) else {
            return Err(HostError::Malformed);
        };
        Self::from_url(&url)
    }

    /// HTTP origin plus the optional base path, without a trailing slash.
    #[must_use]
    pub fn http_base_url(&self) -> &str {
        &self.http_base_url
    }

    /// Full WebSocket URL of the multiplexed `/ws` endpoint.
    #[must_use]
    pub fn ws_url(&self) -> &str {
        &self.ws_url
    }

    // TODO: can the `hostaddr` crate (validated host[:port] with IDNA, 1.1.0) simplify this? It
    // does not cover the scheme, base path, and query/fragment checks that `url` provides.
    fn from_url(url: &Url) -> Result<Self, HostError> {
        match url.scheme() {
            "http" | "https" => {}
            _ => return Err(HostError::InvalidScheme),
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(HostError::Credentials);
        }
        if url.query().is_some() || url.fragment().is_some() {
            return Err(HostError::QueryOrFragment);
        }
        if url.host_str().is_none() {
            return Err(HostError::MissingHostname);
        }
        // Credentials were rejected above, so the authority is the host with its port.
        let authority = url.authority();
        let base_path = url.path().trim_end_matches('/');
        let ws_scheme = if url.scheme() == "https" { "wss" } else { "ws" };
        Ok(Self {
            http_base_url: format!("{}://{authority}{base_path}", url.scheme()),
            ws_url: format!("{ws_scheme}://{authority}{base_path}{WS_PATH}"),
        })
    }
}
