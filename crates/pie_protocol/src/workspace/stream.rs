//! Workspace catalog stream payloads.

use serde::{Deserialize, Serialize};

use super::summary::SessionSummary;
use crate::ids::SessionId;

/// Full session catalog, sent on connect and whenever the server rebuilds its view.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CatalogSnapshot {
    /// Catalog rows.
    pub sessions: Vec<SessionSummary>,
    /// Server time when the snapshot was built, in Unix epoch milliseconds.
    pub updated_at_ms: i64,
}

/// One message of the live session catalog stream on `/ws`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum CatalogStreamMessage {
    /// The client replaces its whole catalog with this snapshot.
    #[serde(rename = "catalog:snapshot")]
    Snapshot {
        /// Catalog contents.
        snapshot: CatalogSnapshot,
    },
    /// One created or changed session; the client replaces the whole row.
    #[serde(rename = "catalog:upsert")]
    Upsert {
        /// Updated row.
        session: SessionSummary,
    },
    /// One deleted session.
    #[serde(rename = "catalog:remove")]
    Remove {
        /// Deleted session id.
        id: SessionId,
    },
}
