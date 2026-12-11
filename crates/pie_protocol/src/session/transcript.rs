//! Session transcript payloads.

use serde::{Deserialize, Serialize};

use crate::ids::{SessionEntriesVersion, SessionEntryId};
use crate::pi_sdk::SessionEntry;

/// Entries of one transcript slice: carried inline, or fetched over HTTP.
#[expect(
    clippy::empty_enum_variants_with_brackets,
    reason = "an empty struct variant makes deny_unknown_fields reject extra keys"
)]
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "mode", deny_unknown_fields, rename_all = "lowercase")]
pub enum SessionEntries {
    /// The slice travels in this message.
    Inline {
        /// Append-only session entries.
        data: Vec<SessionEntry>,
    },
    /// The client reads the slice from `GET /api/sessions/:id/transcript`.
    Fetch {},
}

/// How a transcript relates to the entries the client already holds.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionTranscriptMode {
    /// Only entries that follow the client's cursor.
    Appended,
    /// The complete transcript.
    Full,
}

/// Query of the transcript endpoint and of the session socket handshake.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionTranscriptQuery {
    /// Echo of the `entriesVersion` that carried the client's cached entries.
    #[serde(
        default,
        deserialize_with = "crate::serde_helpers::optional_not_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub entries_version: Option<SessionEntriesVersion>,
    /// Resume after this entry id; an unknown id yields a full transcript.
    #[serde(
        default,
        deserialize_with = "crate::serde_helpers::optional_not_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub since: Option<SessionEntryId>,
}

/// Transcript carried by the session snapshot, every live transcript message, and the endpoint.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionTranscript {
    /// Entries of this slice.
    pub entries: SessionEntries,
    /// Entry shapes version shared by every entry of this transcript.
    pub entries_version: SessionEntriesVersion,
    /// Current branch tip, or `null` for a session with no entries.
    #[serde(deserialize_with = "crate::serde_helpers::required_nullable")]
    pub leaf_id: Option<SessionEntryId>,
    /// Whether the transcript continues after the client's cursor or replaces it.
    pub mode: SessionTranscriptMode,
}
