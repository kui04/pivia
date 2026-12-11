//! Health endpoint payloads.

use serde::{Deserialize, Serialize};

use crate::ids::HostId;

/// Status literal returned by the health endpoint.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
pub enum HealthStatus {
    /// The server is running.
    #[serde(rename = "ok")]
    Ok,
}

/// Response payload returned by `GET /api/health`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HealthResponse {
    /// Stable unique identifier of the server instance.
    pub host_id: HostId,
    /// Liveness marker.
    pub status: HealthStatus,
    /// Version string of the server.
    pub version: String,
}
