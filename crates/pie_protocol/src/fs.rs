//! Filesystem browsing payloads.

use serde::{Deserialize, Serialize};

/// Query parameters accepted by `GET /api/fs/directories`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryListQuery {
    /// Directory to list; a blank or omitted path lists the server working directory.
    #[serde(
        default,
        deserialize_with = "crate::serde_helpers::optional_not_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub path: Option<String>,
}

/// Response payload returned by `GET /api/fs/directories`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryListResponse {
    /// Immediate subdirectory names inside `path`, sorted case-insensitively.
    pub directories: Vec<String>,
    /// Parent directory path, or `null` at the filesystem root.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub parent: Option<String>,
    /// Canonical resolved directory path on the server.
    pub path: String,
    /// True when `path` holds more subdirectories than the server returns.
    pub truncated: bool,
}
