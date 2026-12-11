//! Session branch endpoint payloads.

use serde::{Deserialize, Serialize};

use crate::ids::{SessionEntryId, SessionId};

/// Where a branch ends relative to the selected entry.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionBranchPosition {
    /// End the branch before the selected user message and return its text.
    Before,
    /// Keep the selected entry.
    At,
}

/// Request payload accepted by `POST /api/sessions/:id/branch`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionBranchRequest {
    /// Entry the branch ends at; omit to branch at the current leaf.
    #[serde(
        default,
        deserialize_with = "crate::serde_helpers::optional_not_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub entry_id: Option<SessionEntryId>,
    /// Placement of the branch; defaults to `before` and is ignored without `entry_id`.
    #[serde(
        default,
        deserialize_with = "crate::serde_helpers::optional_not_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub position: Option<SessionBranchPosition>,
}

/// Response payload returned by `POST /api/sessions/:id/branch`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionBranchResponse {
    /// Text of the user message the branch starts before, or `null` otherwise.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub selected_text: Option<String>,
    /// Branched session, which the client opens with `session:attach` on `/ws`.
    pub session_id: SessionId,
}
