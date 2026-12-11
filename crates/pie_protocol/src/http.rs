//! HTTP error envelope shared by every endpoint.

use serde::{Deserialize, Serialize};

/// Standard JSON error envelope returned by HTTP endpoints.
///
/// The HTTP status carries the failure class, so the body only adds the human-readable
/// detail.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct HttpErrorResponse {
    /// Human-readable detail for the failure.
    pub message: String,
}
