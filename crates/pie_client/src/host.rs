//! Host address normalization shared by the HTTP and WebSocket transports.

use std::fmt;
use std::str::FromStr;

use pie_protocol::WS_PATH;
use thiserror::Error;
use url::Url;

/// Why a host address was rejected.
///
/// `Display` of each variant is the user-facing reason.
#[derive(Clone, Copy, Debug, Error, Eq, PartialEq)]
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
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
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
        let Some((scheme, rest)) = trimmed.split_once("://") else {
            return Err(HostError::InvalidScheme);
        };
        if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
            return Err(HostError::InvalidScheme);
        }
        // Like a browser, `url` reads `https:///path` as the host `path`; the user left out the
        // hostname, so the address is reported as such instead of being accepted.
        if rest.starts_with(['/', '\\']) {
            return Err(HostError::MissingHostname);
        }
        // The parser's reason is not user-facing text, so parse failures map to fixed reasons.
        let url = match Url::parse(trimmed) {
            Ok(url) => url,
            Err(url::ParseError::EmptyHost) => return Err(HostError::MissingHostname),
            Err(_) => return Err(HostError::Malformed),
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

impl fmt::Display for HostAddr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.http_base_url)
    }
}

impl FromStr for HostAddr {
    type Err = HostError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}
