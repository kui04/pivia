//! Pure transcript reduction for the session cache; the shells persist what it returns.

pub mod eviction;

use std::collections::HashSet;
use std::io;
use std::num::NonZeroU32;
use std::sync::Arc;

use pie_protocol::ids::{HostId, SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::pi_sdk::SessionEntry;
use pie_protocol::session::{SessionEntries, SessionTranscript, SessionTranscriptMode};

use crate::EpochMs;

/// Cached transcript of one session, reduced from the inline slices that arrived so far.
///
/// Entries are shared, so merging a slice copies pointers and never the JSON payloads that
/// stream at message rate.
#[derive(Clone, Debug, PartialEq)]
pub struct CachedTranscript {
    /// Entries of the session in arrival order.
    pub entries: Vec<Arc<SessionEntry>>,
    /// Version shared by every entry.
    pub entries_version: SessionEntriesVersion,
    /// Branch tip the server reported, or `None` for a session without entries.
    pub leaf_id: Option<SessionEntryId>,
    /// Wall-clock time of the slice that produced this transcript.
    pub updated_at_ms: EpochMs,
}

impl CachedTranscript {
    /// A transcript that holds exactly the entries of `inline`.
    #[must_use]
    pub fn from_inline(inline: InlineTranscript, updated_at_ms: EpochMs) -> Self {
        let InlineTranscript {
            entries_version,
            entries,
            leaf_id,
            ..
        } = inline;
        Self {
            entries: entries.into_iter().map(Arc::new).collect(),
            entries_version,
            leaf_id,
            updated_at_ms,
        }
    }

    /// Cursor that resumes after the last cached entry, or `None` when there is none.
    ///
    /// The last entry must carry an id: `since` has to name a concrete entry, so an entry
    /// without one leaves the cache without a cursor and the next attach fetches in full.
    #[must_use]
    pub fn cursor(&self) -> Option<SessionResumeCursor> {
        let since = self.entries.last()?.id()?;
        Some(SessionResumeCursor {
            entries_version: self.entries_version.clone(),
            since: SessionEntryId::parse(since).ok()?,
        })
    }
}

/// The entries of a cached session: none, or a positive count with the id of the last one.
///
/// The shape keeps a stored record consistent: a session with entries always names its last
/// one, and a session without entries never does.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EntryTail {
    /// The session has no entries.
    Empty,
    /// The session has `count` entries, and `id` is the last one.
    Last {
        /// Number of entries, always at least one.
        count: NonZeroU32,
        /// Id of the last entry.
        id: SessionEntryId,
    },
}

/// Metadata of one cached session, stored apart from the entries for quick cursor reads.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionMeta {
    /// Estimated bytes of the session entries.
    pub approx_bytes: usize,
    /// Version shared by every entry.
    pub entries_version: SessionEntriesVersion,
    /// Host the session belongs to.
    pub host_id: HostId,
    /// Wall-clock time of the last access.
    pub last_accessed_at_ms: EpochMs,
    /// Branch tip the server reported, or `None` for a session without entries.
    pub leaf_id: Option<SessionEntryId>,
    /// The session.
    pub session_id: SessionId,
    /// Entry count and last entry, or the fact that there are none.
    pub tail: EntryTail,
    /// Wall-clock time of the slice that produced the cached transcript.
    pub updated_at_ms: EpochMs,
}

impl SessionMeta {
    /// The metadata of `transcript`, or `None` when its last entry carries no id.
    ///
    /// A session with entries must name its last one, so a transcript that ends in an entry
    /// without an id, or that has more than `u32::MAX` entries, cannot be stored.
    #[must_use]
    pub fn from_transcript(
        host_id: HostId,
        session_id: SessionId,
        transcript: &CachedTranscript,
        last_accessed_at_ms: EpochMs,
    ) -> Option<Self> {
        let tail = if transcript.entries.is_empty() {
            EntryTail::Empty
        } else {
            let last = transcript.entries.last().and_then(|entry| entry.id())?;
            let id = SessionEntryId::parse(last).ok()?;
            // A count above u32::MAX cannot be stored either, so the conversion stays checked.
            let count = u32::try_from(transcript.entries.len())
                .ok()
                .and_then(NonZeroU32::new)?;
            EntryTail::Last { count, id }
        };
        Some(Self {
            approx_bytes: estimate_entries_bytes(&transcript.entries),
            entries_version: transcript.entries_version.clone(),
            host_id,
            last_accessed_at_ms,
            leaf_id: transcript.leaf_id.clone(),
            session_id,
            tail,
            updated_at_ms: transcript.updated_at_ms,
        })
    }
}

/// Cursor echoed to `session:attach` and `GET /api/sessions/:id/transcript`.
///
/// Pairing the version with the last entry id keeps a partial cursor out of storage.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionResumeCursor {
    /// Version of the entries the cache holds.
    pub entries_version: SessionEntriesVersion,
    /// Last entry the cache holds; the server resumes after it.
    pub since: SessionEntryId,
}

/// The inline part of a wire transcript, taken out of it.
///
/// A `fetch` transcript never produces one, so entries that still need an HTTP round trip
/// cannot enter the cache.
#[derive(Clone, Debug)]
pub struct InlineTranscript {
    /// Whether the slice replaces the cached transcript or continues it.
    pub mode: SessionTranscriptMode,
    /// Version shared by every entry of the slice.
    pub entries_version: SessionEntriesVersion,
    /// Entries of the slice.
    pub entries: Vec<SessionEntry>,
    /// Branch tip the server reported, or `None` for a session without entries.
    pub leaf_id: Option<SessionEntryId>,
}

impl InlineTranscript {
    /// Takes the inline entries out of `transcript`, or `None` when it carries a fetch marker.
    #[must_use]
    pub fn inline(transcript: SessionTranscript) -> Option<Self> {
        let SessionTranscript {
            entries: SessionEntries::Inline { data },
            entries_version,
            leaf_id,
            mode,
        } = transcript
        else {
            return None;
        };
        Some(Self {
            mode,
            entries_version,
            entries: data,
            leaf_id,
        })
    }
}

/// Outcome of reducing an inline slice onto the cached transcript.
#[derive(Clone, Debug, PartialEq)]
pub enum ApplyResult {
    /// The slice replaced or continued the cached transcript.
    Applied(CachedTranscript),
    /// An appended slice does not continue the cached transcript.
    CursorMismatch(CursorMismatch),
}

/// Why an appended slice does not continue the cached transcript.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CursorMismatch {
    /// The slice has another version than the cached transcript.
    EntriesVersionChanged,
    /// No transcript is cached to continue.
    MissingBase,
}

/// Reduces `incoming` onto `current`.
///
/// A full slice replaces the cached transcript. An appended slice continues only a cached
/// transcript with the same version, and adds each entry whose id is not cached yet; an entry
/// without an id never matches a cached one, so it is always added.
#[must_use]
pub fn reduce_transcript(
    current: Option<&CachedTranscript>,
    incoming: InlineTranscript,
    updated_at_ms: EpochMs,
) -> ApplyResult {
    if incoming.mode == SessionTranscriptMode::Full {
        return ApplyResult::Applied(CachedTranscript::from_inline(incoming, updated_at_ms));
    }
    let Some(current) = current else {
        return ApplyResult::CursorMismatch(CursorMismatch::MissingBase);
    };
    if current.entries_version != incoming.entries_version {
        return ApplyResult::CursorMismatch(CursorMismatch::EntriesVersionChanged);
    }
    let InlineTranscript {
        entries, leaf_id, ..
    } = incoming;

    let base_ids: HashSet<&str> = current
        .entries
        .iter()
        .filter_map(|entry| entry.id())
        .collect();
    // The slice is scanned before any entry moves into the merged transcript, because the
    // duplicate check borrows the ids and an entry cannot move while it is borrowed.
    let mut slice_ids: HashSet<&str> = HashSet::with_capacity(entries.len());
    let first_in_slice: Vec<bool> = entries
        .iter()
        .map(|entry| entry.id().is_none_or(|id| slice_ids.insert(id)))
        .collect();
    let mut merged = Vec::with_capacity(current.entries.len() + entries.len());
    merged.extend(current.entries.iter().cloned());
    for (entry, first_in_slice) in entries.into_iter().zip(first_in_slice) {
        let is_new = first_in_slice && entry.id().is_none_or(|id| !base_ids.contains(id));
        if is_new {
            merged.push(Arc::new(entry));
        }
    }
    ApplyResult::Applied(CachedTranscript {
        entries: merged,
        entries_version: current.entries_version.clone(),
        leaf_id,
        updated_at_ms,
    })
}

/// `io::Write` sink that counts serialized bytes without allocating a buffer.
struct CountingWriter(usize);

impl io::Write for CountingWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0 = self.0.saturating_add(buf.len());
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Estimated UTF-8 bytes that `entry` takes up in storage, measured on its compact JSON text.
#[must_use]
pub fn estimate_entry_bytes(entry: &SessionEntry) -> usize {
    let mut counter = CountingWriter(0);
    // Serializing a JSON value cannot fail; zero keeps a sum finite if it ever did.
    serde_json::to_writer(&mut counter, entry.as_value()).map_or(0, |()| counter.0)
}

/// Sum of [`estimate_entry_bytes`] over every entry, saturating on overflow.
#[must_use]
pub fn estimate_entries_bytes(entries: &[Arc<SessionEntry>]) -> usize {
    entries.iter().fold(0_usize, |acc, entry| {
        acc.saturating_add(estimate_entry_bytes(entry))
    })
}
