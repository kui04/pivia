//! Transcript synchronization of one attached session.
//!
//! A slice bigger than the inline limit arrives as a `fetch` marker: the driver reads it over HTTP
//! and feeds the result back, while the socket keeps streaming. Slices that arrive during that
//! read are staged, so no entry falls between the cursor the read started from and its answer.

use std::collections::HashSet;
use std::sync::Arc;

use pie_protocol::session::{SessionTranscript, SessionTranscriptMode};

use crate::EpochMs;
use crate::cache::{
    ApplyResult, CachedTranscript, InlineTranscript, SessionResumeCursor, reduce_transcript,
};

/// Entries staged while one HTTP read runs; a bigger backlog escalates to a follow-up or full read.
pub const STAGED_ENTRY_LIMIT: usize = 4_096;

/// Where the transcript of the session stands.
#[derive(Clone, Debug)]
pub enum TranscriptSyncState {
    /// The client holds the transcript the server describes.
    Synced,
    /// The client reads the transcript over HTTP and stages what the socket sends meanwhile.
    Fetching(Fetching),
    /// The last read failed; the cached entries stay on screen.
    SyncError {
        /// Failure detail to show.
        message: String,
    },
}

/// One HTTP read of the transcript, and the socket slices it has to absorb.
#[derive(Clone, Debug)]
pub struct Fetching {
    /// Identifies this read; a result with another generation is stale and is dropped.
    pub generation: u64,
    /// Cursor the read resumes from, or `None` when it reads the whole transcript.
    pub base_cursor: Option<SessionResumeCursor>,
    /// Slices that arrived after the read started.
    pub staged: Vec<InlineTranscript>,
    /// Whether staged slices overflowed [`STAGED_ENTRY_LIMIT`] or another `fetch` marker arrived
    /// while this read was in flight, requiring a follow-up read once it finishes.
    pub staged_overflowed: bool,
}

impl Fetching {
    /// Entries waiting in [`Self::staged`].
    #[must_use]
    pub fn staged_entry_count(&self) -> usize {
        self.staged.iter().map(|slice| slice.entries.len()).sum()
    }
}

/// Events the driver feeds into [`SessionStateMachine::step`].
#[derive(Clone, Debug)]
pub enum SessionInput {
    /// `session:attached` or `session:snapshot`: the server describes the session.
    Snapshot {
        /// Transcript the server describes it with.
        transcript: SessionTranscript,
    },
    /// `session:transcript`: one slice of a transcript that changed.
    Transcript {
        /// The changed slice.
        transcript: SessionTranscript,
    },
    /// The socket is gone; any in-flight read is abandoned so a re-attach takes over cleanly.
    ConnectionLost,
    /// The driver finished the read it started with [`SessionEffect::ReadTranscript`].
    ReadFinished {
        /// Generation the read ran with; a read with another generation is stale.
        generation: u64,
        /// The answer, or why there is none.
        result: Result<SessionTranscript, SessionReadError>,
    },
}

/// Why a transcript read produced no transcript.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SessionReadError {
    /// The server answered `409`: the socket is no longer attached to the session.
    NotAttached,
    /// Any other failure, with a message to show.
    Transport {
        /// Failure detail.
        message: String,
    },
}

/// Actions the driver performs for [`SessionStateMachine`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SessionEffect {
    /// Read the transcript over HTTP and feed the result back with
    /// [`SessionInput::ReadFinished`]; an older `generation` is stale.
    ReadTranscript {
        /// Generation of this read; see [`Fetching::generation`].
        generation: u64,
        /// Cursor to resume from, or `None` to read the whole transcript.
        cursor: Option<SessionResumeCursor>,
    },
    /// Attach the socket to the session again, now that the server no longer knows this socket.
    Reattach {
        /// Cursor to resume from, or `None` to read the whole transcript.
        cursor: Option<SessionResumeCursor>,
    },
}

/// Outcome of one [`SessionStateMachine::step`] transition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionStepOutcome {
    /// Whether the cached transcript or synchronization state changed.
    pub changed: bool,
    /// Actions the driver must perform.
    pub effects: Vec<SessionEffect>,
}

/// The transcript of one attached session, without any I/O.
#[derive(Clone, Debug)]
pub struct SessionStateMachine {
    sync: TranscriptSyncState,
    transcript: Option<CachedTranscript>,
    next_generation: u64,
}

impl Default for SessionStateMachine {
    fn default() -> Self {
        Self {
            sync: TranscriptSyncState::Synced,
            transcript: None,
            next_generation: 0,
        }
    }
}

impl SessionStateMachine {
    /// Where the transcript stands.
    #[must_use]
    pub fn sync(&self) -> &TranscriptSyncState {
        &self.sync
    }

    /// The transcript the client holds, or `None` before the first slice.
    #[must_use]
    pub fn transcript(&self) -> Option<&CachedTranscript> {
        self.transcript.as_ref()
    }

    /// Cursor that resumes after the cached entries.
    #[must_use]
    pub fn cursor(&self) -> Option<SessionResumeCursor> {
        self.transcript.as_ref()?.cursor()
    }

    /// Switches the machine to another session (or clears it), invalidating any in-flight read.
    pub fn reset(&mut self, cached: Option<CachedTranscript>) {
        self.sync = TranscriptSyncState::Synced;
        self.transcript = cached;
    }

    /// Records a sync failure while keeping any cached transcript on screen.
    pub fn set_sync_error(&mut self, message: String) {
        self.sync = TranscriptSyncState::SyncError { message };
    }

    /// Applies `input` at wall-clock time `now` and returns whether state changed plus effects.
    pub fn step(&mut self, input: SessionInput, now: EpochMs) -> SessionStepOutcome {
        let mut effects = Vec::new();
        let changed = match input {
            SessionInput::Snapshot { transcript } | SessionInput::Transcript { transcript } => {
                self.apply_slice(transcript, now, &mut effects)
            }
            SessionInput::ConnectionLost => self.connection_lost(),
            SessionInput::ReadFinished { generation, result } => {
                self.finish_read(generation, result, now, &mut effects)
            }
        };
        SessionStepOutcome { changed, effects }
    }

    fn apply_slice(
        &mut self,
        transcript: SessionTranscript,
        now: EpochMs,
        effects: &mut Vec<SessionEffect>,
    ) -> bool {
        let mode = transcript.mode;
        let Some(inline) = InlineTranscript::inline(transcript) else {
            return self.handle_fetch_marker(mode, effects);
        };
        if mode == SessionTranscriptMode::Full {
            self.transcript = Some(CachedTranscript::from_inline(inline, now));
            self.sync = TranscriptSyncState::Synced;
            return true;
        }
        if matches!(self.sync, TranscriptSyncState::Fetching(_)) {
            return self.stage(inline, effects);
        }
        match reduce_transcript(self.transcript.as_ref(), inline, now) {
            ApplyResult::Applied(transcript) => {
                self.transcript = Some(transcript);
                self.sync = TranscriptSyncState::Synced;
            }
            // The cached entries do not continue the slice, so they stay on screen while the
            // whole transcript is read again.
            ApplyResult::CursorMismatch(_) => self.start_read(None, effects),
        }
        true
    }

    fn handle_fetch_marker(
        &mut self,
        mode: SessionTranscriptMode,
        effects: &mut Vec<SessionEffect>,
    ) -> bool {
        if let TranscriptSyncState::Fetching(fetching) = &mut self.sync {
            if mode == SessionTranscriptMode::Full && fetching.base_cursor.is_some() {
                // Escalate an incremental read directly to a full read.
                self.start_read(None, effects);
                return true;
            }
            // Keep the in-flight read running and schedule a catch-up read when it finishes.
            let changed = !fetching.staged.is_empty() || !fetching.staged_overflowed;
            fetching.staged.clear();
            fetching.staged_overflowed = true;
            return changed;
        }
        self.start_read(self.resume_cursor(mode), effects);
        true
    }

    /// The cursor a read starts from, or `None` when the server offers the whole transcript.
    fn resume_cursor(&self, mode: SessionTranscriptMode) -> Option<SessionResumeCursor> {
        match mode {
            SessionTranscriptMode::Appended => self.cursor(),
            SessionTranscriptMode::Full => None,
        }
    }

    fn start_read(
        &mut self,
        cursor: Option<SessionResumeCursor>,
        effects: &mut Vec<SessionEffect>,
    ) {
        // Every read gets its own generation, so the answer of an earlier one is recognizably
        // stale; leaving a read for `Synced` or `SyncError` also ends it.
        self.next_generation += 1;
        let generation = self.next_generation;
        effects.push(SessionEffect::ReadTranscript {
            generation,
            cursor: cursor.clone(),
        });
        self.sync = TranscriptSyncState::Fetching(Fetching {
            generation,
            base_cursor: cursor,
            staged: Vec::new(),
            staged_overflowed: false,
        });
    }

    fn connection_lost(&mut self) -> bool {
        if let TranscriptSyncState::Fetching(fetching) = &self.sync {
            tracing::debug!(
                slices = fetching.staged.len(),
                "ended the in-flight transcript read after the socket closed"
            );
            self.sync = TranscriptSyncState::Synced;
            return true;
        }
        false
    }

    fn finish_read(
        &mut self,
        generation: u64,
        result: Result<SessionTranscript, SessionReadError>,
        now: EpochMs,
        effects: &mut Vec<SessionEffect>,
    ) -> bool {
        let reading = matches!(
            &self.sync,
            TranscriptSyncState::Fetching(fetching) if fetching.generation == generation
        );
        if !reading {
            return false;
        }
        let TranscriptSyncState::Fetching(Fetching {
            staged,
            staged_overflowed,
            ..
        }) = std::mem::replace(&mut self.sync, TranscriptSyncState::Synced)
        else {
            return false;
        };
        let transcript = match result {
            Ok(transcript) => transcript,
            Err(SessionReadError::NotAttached) => {
                // The socket lost the session; the re-attach brings a fresh snapshot.
                let cursor = self.cursor();
                self.sync = TranscriptSyncState::SyncError {
                    message: "The session is no longer attached.".to_owned(),
                };
                effects.push(SessionEffect::Reattach { cursor });
                return true;
            }
            Err(SessionReadError::Transport { message }) => {
                self.sync = TranscriptSyncState::SyncError { message };
                return true;
            }
        };
        let Some(inline) = InlineTranscript::inline(transcript) else {
            // Reading again would loop, so the mismatch is reported instead.
            tracing::warn!("transcript read answered with another fetch request");
            self.sync = TranscriptSyncState::SyncError {
                message: "The server asked for another transcript read.".to_owned(),
            };
            return true;
        };
        if inline.mode == SessionTranscriptMode::Full {
            self.transcript = Some(CachedTranscript::from_inline(inline, now));
        } else {
            match reduce_transcript(self.transcript.as_ref(), inline, now) {
                ApplyResult::Applied(transcript) => self.transcript = Some(transcript),
                ApplyResult::CursorMismatch(_) => {
                    self.start_read(None, effects);
                    return true;
                }
            }
        }
        let Some(transcript) = self.transcript.as_mut() else {
            return true;
        };
        transcript.updated_at_ms = now;
        if staged_overflowed {
            // Slices were dropped while this read ran, so catch up once from the new cursor.
            let cursor = self.cursor();
            self.start_read(cursor, effects);
            return true;
        }
        match replay_staged(transcript, staged) {
            ReplayOutcome::Clean => self.sync = TranscriptSyncState::Synced,
            ReplayOutcome::VerifyTip => {
                // A staged slice switched branch without adding entries, so verify the tip.
                let cursor = self.cursor();
                self.start_read(cursor, effects);
            }
            ReplayOutcome::VersionMismatch => {
                // A staged slice crossed an entries_version boundary, so read the whole transcript.
                self.start_read(None, effects);
            }
        }
        true
    }

    fn stage(&mut self, inline: InlineTranscript, effects: &mut Vec<SessionEffect>) -> bool {
        let resuming = match &mut self.sync {
            TranscriptSyncState::Fetching(fetching) => {
                if fetching.staged_overflowed {
                    return false;
                }
                fetching.staged.push(inline);
                if fetching.staged_entry_count() <= STAGED_ENTRY_LIMIT {
                    return true;
                }
                fetching.staged.clear();
                fetching.staged_overflowed = true;
                fetching.base_cursor.is_some()
            }
            // Staging only happens during a read; a stale call cannot reach this point.
            TranscriptSyncState::Synced | TranscriptSyncState::SyncError { .. } => return false,
        };
        tracing::warn!(
            limit = STAGED_ENTRY_LIMIT,
            "dropped the transcript staged during a read"
        );
        if resuming {
            // The resuming read lost its base, so read the whole transcript instead.
            self.start_read(None, effects);
        }
        true
    }
}

/// Outcome of replaying staged slices onto a finished HTTP read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReplayOutcome {
    Clean,
    VerifyTip,
    VersionMismatch,
}

/// Adds the slices staged during a read to `transcript` and reports any required follow-up.
///
/// A slice may move the branch tip only when it adds an entry the read did not already carry:
/// the read started before the slice arrived, so its own tip is older. A slice that switched
/// branch without adding entries leaves the tip open, which the caller verifies with one read.
fn replay_staged(
    transcript: &mut CachedTranscript,
    staged: Vec<InlineTranscript>,
) -> ReplayOutcome {
    let mut ids: HashSet<String> = transcript
        .entries
        .iter()
        .filter_map(|entry| entry.id().map(ToOwned::to_owned))
        .collect();
    let mut branch_switch = false;
    for slice in staged {
        if slice.entries_version != transcript.entries_version {
            return ReplayOutcome::VersionMismatch;
        }
        let is_empty = slice.entries.is_empty();
        let mut contributed = false;
        for entry in slice.entries {
            let id = entry.id().map(ToOwned::to_owned);
            let is_new = id.as_ref().is_none_or(|id| !ids.contains(id));
            if !is_new {
                continue;
            }
            if let Some(id) = id {
                ids.insert(id);
            }
            transcript.entries.push(Arc::new(entry));
            contributed = true;
        }
        if contributed {
            transcript.leaf_id = slice.leaf_id;
            branch_switch = false;
        } else if is_empty && slice.leaf_id != transcript.leaf_id {
            branch_switch = true;
        }
    }
    if branch_switch {
        ReplayOutcome::VerifyTip
    } else {
        ReplayOutcome::Clean
    }
}
