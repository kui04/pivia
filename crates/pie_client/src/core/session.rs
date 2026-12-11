//! Transcript synchronization of one attached session.
//!
//! A slice bigger than the inline limit arrives as a `fetch` marker: the driver reads it over HTTP
//! and feeds the result back, while the socket keeps streaming. Slices that arrive during that
//! read are staged, so no entry falls between the cursor the read started from and its answer.

use std::collections::HashSet;
use std::sync::Arc;

use pie_protocol::session::{SessionTranscript, SessionTranscriptMode};

use crate::cache::{
    ApplyResult, CachedTranscript, InlineTranscript, SessionResumeCursor, reduce_transcript,
};

/// Entries staged while one HTTP read runs; a bigger backlog escalates to a full read.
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
    /// The socket is gone; entries staged for a read would arrive again after the re-attach.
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
    /// [`SessionInput::Transcript`]; an older `generation` is stale.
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

    /// Applies `input` at logical time `now_ms` and returns what the driver must do.
    pub fn step(&mut self, input: SessionInput, now_ms: u64) -> Vec<SessionEffect> {
        let mut effects = Vec::new();
        match input {
            SessionInput::Snapshot { transcript } => {
                self.apply_snapshot(transcript, now_ms, &mut effects);
            }
            SessionInput::Transcript { transcript } => {
                self.apply_transcript(transcript, now_ms, &mut effects);
            }
            SessionInput::ConnectionLost => self.connection_lost(),
            SessionInput::ReadFinished { generation, result } => {
                self.finish_read(generation, result, now_ms, &mut effects);
            }
        }
        effects
    }

    fn apply_snapshot(
        &mut self,
        transcript: SessionTranscript,
        now_ms: u64,
        effects: &mut Vec<SessionEffect>,
    ) {
        let mode = transcript.mode;
        let Some(inline) = InlineTranscript::inline(transcript) else {
            self.start_read(self.resume_cursor(mode), effects);
            return;
        };
        if mode == SessionTranscriptMode::Full {
            self.transcript = Some(CachedTranscript::from_inline(inline, now_ms));
        } else {
            match reduce_transcript(self.transcript.as_ref(), inline, now_ms) {
                ApplyResult::Applied(transcript) => self.transcript = Some(transcript),
                // The cached entries do not continue the snapshot, so they stay on screen
                // while the whole transcript is read again.
                ApplyResult::CursorMismatch(_) => {
                    self.start_read(None, effects);
                    return;
                }
            }
        }
        self.sync = TranscriptSyncState::Synced;
    }

    fn apply_transcript(
        &mut self,
        transcript: SessionTranscript,
        now_ms: u64,
        effects: &mut Vec<SessionEffect>,
    ) {
        let mode = transcript.mode;
        let Some(inline) = InlineTranscript::inline(transcript) else {
            self.start_read(self.resume_cursor(mode), effects);
            return;
        };
        if mode == SessionTranscriptMode::Full {
            self.transcript = Some(CachedTranscript::from_inline(inline, now_ms));
            self.sync = TranscriptSyncState::Synced;
            return;
        }
        if matches!(self.sync, TranscriptSyncState::Fetching(_)) {
            self.stage(inline, effects);
            return;
        }
        match reduce_transcript(self.transcript.as_ref(), inline, now_ms) {
            ApplyResult::Applied(transcript) => {
                self.transcript = Some(transcript);
                self.sync = TranscriptSyncState::Synced;
            }
            ApplyResult::CursorMismatch(_) => self.start_read(None, effects),
        }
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
        });
    }

    fn connection_lost(&mut self) {
        if let TranscriptSyncState::Fetching(fetching) = &mut self.sync
            && !fetching.staged.is_empty()
        {
            tracing::debug!(
                slices = fetching.staged.len(),
                "dropped the transcript staged before the socket closed"
            );
            fetching.staged.clear();
        }
    }

    fn finish_read(
        &mut self,
        generation: u64,
        result: Result<SessionTranscript, SessionReadError>,
        now_ms: u64,
        effects: &mut Vec<SessionEffect>,
    ) {
        let reading = matches!(
            &self.sync,
            TranscriptSyncState::Fetching(fetching) if fetching.generation == generation
        );
        if !reading {
            return;
        }
        let TranscriptSyncState::Fetching(Fetching { staged, .. }) =
            std::mem::replace(&mut self.sync, TranscriptSyncState::Synced)
        else {
            return;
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
                return;
            }
            Err(SessionReadError::Transport { message }) => {
                self.sync = TranscriptSyncState::SyncError { message };
                return;
            }
        };
        let Some(inline) = InlineTranscript::inline(transcript) else {
            // Reading again would loop, so the mismatch is reported instead.
            tracing::warn!("transcript read answered with another fetch request");
            self.sync = TranscriptSyncState::SyncError {
                message: "The server asked for another transcript read.".to_owned(),
            };
            return;
        };
        if inline.mode == SessionTranscriptMode::Full {
            self.transcript = Some(CachedTranscript::from_inline(inline, now_ms));
        } else {
            match reduce_transcript(self.transcript.as_ref(), inline, now_ms) {
                ApplyResult::Applied(transcript) => self.transcript = Some(transcript),
                ApplyResult::CursorMismatch(_) => {
                    self.start_read(None, effects);
                    return;
                }
            }
        }
        let Some(transcript) = self.transcript.as_mut() else {
            return;
        };
        transcript.updated_at_ms = now_ms;
        let branch_switch = replay_staged(transcript, staged);
        self.sync = TranscriptSyncState::Synced;
        if branch_switch {
            // A staged slice switched branch without adding entries, so the tip needs one check.
            let cursor = self.cursor();
            self.start_read(cursor, effects);
        }
    }

    fn stage(&mut self, inline: InlineTranscript, effects: &mut Vec<SessionEffect>) {
        let resuming = match &mut self.sync {
            TranscriptSyncState::Fetching(fetching) => {
                fetching.staged.push(inline);
                if fetching.staged_entry_count() <= STAGED_ENTRY_LIMIT {
                    return;
                }
                fetching.staged.clear();
                fetching.base_cursor.is_some()
            }
            // Staging only happens during a read; a stale call cannot reach this point.
            TranscriptSyncState::Synced | TranscriptSyncState::SyncError { .. } => return,
        };
        tracing::warn!(
            limit = STAGED_ENTRY_LIMIT,
            "dropped the transcript staged during a read"
        );
        if resuming {
            // The resuming read lost its base, so read the whole transcript instead.
            self.start_read(None, effects);
        }
    }
}

/// Adds the slices staged during a read to `transcript` and reports a branch switch.
///
/// A slice may move the branch tip only when it adds an entry the read did not already carry:
/// the read started before the slice arrived, so its own tip is older. A slice that switched
/// branch without adding entries leaves the tip open, which the caller verifies with one read.
fn replay_staged(transcript: &mut CachedTranscript, staged: Vec<InlineTranscript>) -> bool {
    let mut ids: HashSet<String> = transcript
        .entries
        .iter()
        .filter_map(|entry| entry.id().map(ToOwned::to_owned))
        .collect();
    let mut branch_switch = false;
    for slice in staged {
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
        } else if is_empty && slice.leaf_id != transcript.leaf_id {
            branch_switch = true;
        }
    }
    branch_switch
}
