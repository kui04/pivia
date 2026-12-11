use pie_client::core::session::{
    Fetching, STAGED_ENTRY_LIMIT, SessionEffect, SessionInput, SessionReadError,
    SessionStateMachine, TranscriptSyncState,
};
use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId};
use pie_protocol::pi_sdk::SessionEntry;
use pie_protocol::session::{SessionEntries, SessionTranscript, SessionTranscriptMode};
use serde_json::json;

fn version() -> SessionEntriesVersion {
    SessionEntriesVersion::parse("v1").expect("entries version")
}

fn entry(id: &str) -> SessionEntry {
    SessionEntry::from(json!({
        "id": id,
        "message": { "role": "user", "content": id },
        "parentId": null,
        "timestamp": "2026-01-01T00:00:00.000Z",
        "type": "message",
    }))
}

fn inline(mode: SessionTranscriptMode, ids: &[&str]) -> SessionTranscript {
    let entries: Vec<SessionEntry> = ids.iter().map(|id| entry(id)).collect();
    SessionTranscript {
        entries: SessionEntries::Inline { data: entries },
        entries_version: version(),
        leaf_id: ids
            .last()
            .map(|id| SessionEntryId::parse(*id).expect("entry id")),
        mode,
    }
}

fn fetch(mode: SessionTranscriptMode) -> SessionTranscript {
    SessionTranscript {
        entries: SessionEntries::Fetch {},
        entries_version: version(),
        leaf_id: None,
        mode,
    }
}

fn snapshot(transcript: SessionTranscript) -> SessionInput {
    SessionInput::Snapshot { transcript }
}

fn transcript(transcript: SessionTranscript) -> SessionInput {
    SessionInput::Transcript { transcript }
}

fn read(generation: u64, cursor: Option<&str>) -> SessionEffect {
    SessionEffect::ReadTranscript {
        generation,
        cursor: cursor.map(|since| pie_client::cache::SessionResumeCursor {
            entries_version: version(),
            since: SessionEntryId::parse(since).expect("entry id"),
        }),
    }
}

fn entry_ids(machine: &SessionStateMachine) -> Vec<String> {
    machine.transcript().map_or_else(Vec::new, |transcript| {
        transcript
            .entries
            .iter()
            .filter_map(|entry| entry.id().map(ToOwned::to_owned))
            .collect()
    })
}

fn staged(machine: &SessionStateMachine) -> usize {
    match machine.sync() {
        TranscriptSyncState::Fetching(Fetching { staged, .. }) => staged.len(),
        TranscriptSyncState::Synced | TranscriptSyncState::SyncError { .. } => 0,
    }
}

#[test]
fn a_fetch_snapshot_resumes_from_the_cached_cursor() {
    let mut machine = SessionStateMachine::default();
    assert_eq!(
        machine.step(
            snapshot(inline(SessionTranscriptMode::Full, &["e1", "e2"])),
            1
        ),
        []
    );
    assert_eq!(entry_ids(&machine), ["e1", "e2"]);

    assert_eq!(
        machine.step(snapshot(fetch(SessionTranscriptMode::Appended)), 2),
        [read(1, Some("e2"))]
    );
    assert!(matches!(machine.sync(), TranscriptSyncState::Fetching(_)));
    assert_eq!(entry_ids(&machine), ["e1", "e2"]);

    // A full fetch marker drops the cursor: the read must cover the whole transcript.
    assert_eq!(
        machine.step(transcript(fetch(SessionTranscriptMode::Full)), 3),
        [read(2, None)]
    );
}

#[test]
fn an_appended_slice_without_a_base_reads_everything() {
    let mut machine = SessionStateMachine::default();
    assert_eq!(
        machine.step(
            transcript(inline(SessionTranscriptMode::Appended, &["e1"])),
            5
        ),
        [read(1, None)]
    );
    assert_eq!(staged(&machine), 0);
}

#[test]
fn an_appended_slice_continues_a_synced_transcript() {
    let mut machine = SessionStateMachine::default();
    machine.step(
        snapshot(inline(SessionTranscriptMode::Full, &["e1", "e2"])),
        1,
    );

    assert_eq!(
        machine.step(
            transcript(inline(SessionTranscriptMode::Appended, &["e2", "e3"])),
            2
        ),
        []
    );
    assert_eq!(entry_ids(&machine), ["e1", "e2", "e3"]);
    assert_eq!(machine.cursor().expect("cursor").since.as_str(), "e3");
}

#[test]
fn a_full_slice_replaces_the_transcript_and_cancels_the_read() {
    let mut machine = SessionStateMachine::default();
    machine.step(
        snapshot(inline(SessionTranscriptMode::Full, &["e1", "e2"])),
        1,
    );
    machine.step(transcript(fetch(SessionTranscriptMode::Appended)), 2);
    machine.step(
        transcript(inline(SessionTranscriptMode::Appended, &["e3"])),
        3,
    );
    assert_eq!(staged(&machine), 1);

    assert_eq!(
        machine.step(
            transcript(inline(SessionTranscriptMode::Full, &["e1", "e9"])),
            4
        ),
        []
    );
    assert!(matches!(machine.sync(), TranscriptSyncState::Synced));
    assert_eq!(entry_ids(&machine), ["e1", "e9"]);
}

#[test]
fn slices_stage_while_a_read_runs() {
    let mut machine = SessionStateMachine::default();
    machine.step(snapshot(inline(SessionTranscriptMode::Full, &["e1"])), 1);
    machine.step(snapshot(fetch(SessionTranscriptMode::Appended)), 2);

    assert_eq!(
        machine.step(
            transcript(inline(SessionTranscriptMode::Appended, &["e2"])),
            3
        ),
        []
    );
    assert_eq!(staged(&machine), 1);
    // Staged slices stay out of the transcript until the read merges them.
    assert_eq!(entry_ids(&machine), ["e1"]);

    // A second fetch marker restarts the read on the same cursor and drops the staged slice.
    assert_eq!(
        machine.step(transcript(fetch(SessionTranscriptMode::Appended)), 4),
        [read(2, Some("e1"))]
    );
    assert_eq!(staged(&machine), 0);
}

#[test]
fn more_staged_entries_than_the_limit_escalate_to_a_full_read() {
    let mut machine = SessionStateMachine::default();
    machine.step(snapshot(inline(SessionTranscriptMode::Full, &["e1"])), 1);
    machine.step(snapshot(fetch(SessionTranscriptMode::Appended)), 2);

    let ids: Vec<String> = (0..=STAGED_ENTRY_LIMIT).map(|n| format!("s{n}")).collect();
    let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
    assert_eq!(
        machine.step(transcript(inline(SessionTranscriptMode::Appended, &ids)), 3),
        [read(2, None)]
    );
    assert_eq!(staged(&machine), 0);
}

fn read_finished(generation: u64, transcript: SessionTranscript) -> SessionInput {
    SessionInput::ReadFinished {
        generation,
        result: Ok(transcript),
    }
}

fn leaf_id(machine: &SessionStateMachine) -> Option<String> {
    machine
        .transcript()
        .and_then(|transcript| transcript.leaf_id.as_ref().map(ToString::to_string))
}

/// A machine that holds `e1` and has a read of `e1` in flight.
fn reading() -> SessionStateMachine {
    let mut machine = SessionStateMachine::default();
    machine.step(snapshot(inline(SessionTranscriptMode::Full, &["e1"])), 1);
    machine.step(snapshot(fetch(SessionTranscriptMode::Appended)), 2);
    machine
}

#[test]
fn a_stale_read_result_is_ignored() {
    let mut machine = reading();
    machine.step(
        transcript(inline(SessionTranscriptMode::Full, &["e1", "e2"])),
        3,
    );
    assert_eq!(
        machine.step(
            read_finished(1, inline(SessionTranscriptMode::Appended, &["e9"])),
            4
        ),
        []
    );
    assert_eq!(entry_ids(&machine), ["e1", "e2"]);
}

#[test]
fn a_read_result_merges_the_slices_staged_during_it() {
    let mut machine = reading();
    machine.step(
        transcript(inline(SessionTranscriptMode::Appended, &["e4"])),
        3,
    );
    assert_eq!(staged(&machine), 1);

    assert_eq!(
        machine.step(
            read_finished(1, inline(SessionTranscriptMode::Appended, &["e2"])),
            4
        ),
        []
    );
    assert!(matches!(machine.sync(), TranscriptSyncState::Synced));
    assert_eq!(entry_ids(&machine), ["e1", "e2", "e4"]);
    // The staged slice added `e4`, so its tip wins; the read started before it arrived.
    assert_eq!(leaf_id(&machine).as_deref(), Some("e4"));
}

#[test]
fn a_staged_slice_without_new_entries_keeps_the_read_tip() {
    let mut machine = reading();
    machine.step(
        transcript(inline(SessionTranscriptMode::Appended, &["e2"])),
        3,
    );
    machine.step(
        read_finished(1, inline(SessionTranscriptMode::Appended, &["e2"])),
        4,
    );

    assert_eq!(entry_ids(&machine), ["e1", "e2"]);
    assert_eq!(leaf_id(&machine).as_deref(), Some("e2"));
}

#[test]
fn a_staged_branch_switch_without_entries_asks_for_one_more_read() {
    let mut machine = reading();
    // An empty slice that names another tip: the user switched branch, so no entries follow.
    let switch = SessionTranscript {
        entries: SessionEntries::Inline { data: Vec::new() },
        entries_version: version(),
        leaf_id: Some(SessionEntryId::parse("e9").expect("entry id")),
        mode: SessionTranscriptMode::Appended,
    };
    machine.step(transcript(switch), 3);

    let empty_answer = SessionTranscript {
        entries: SessionEntries::Inline { data: Vec::new() },
        entries_version: version(),
        leaf_id: Some(SessionEntryId::parse("e1").expect("entry id")),
        mode: SessionTranscriptMode::Appended,
    };
    assert_eq!(
        machine.step(read_finished(1, empty_answer), 4),
        [read(2, Some("e1"))]
    );
    assert_eq!(entry_ids(&machine), ["e1"]);
}

#[test]
fn a_read_result_that_asks_for_another_read_fails_without_retrying() {
    let mut machine = reading();
    assert_eq!(
        machine.step(read_finished(1, fetch(SessionTranscriptMode::Appended)), 3),
        []
    );
    assert!(matches!(
        machine.sync(),
        TranscriptSyncState::SyncError { message } if message == "The server asked for another transcript read."
    ));
    assert_eq!(entry_ids(&machine), ["e1"]);
}

#[test]
fn an_unattached_read_re_attaches_and_a_transport_error_surfaces() {
    let mut machine = reading();
    assert_eq!(
        machine.step(
            SessionInput::ReadFinished {
                generation: 1,
                result: Err(SessionReadError::NotAttached),
            },
            3
        ),
        [SessionEffect::Reattach {
            cursor: machine.cursor(),
        }]
    );
    assert!(matches!(
        machine.sync(),
        TranscriptSyncState::SyncError { message } if message == "The session is no longer attached."
    ));

    let mut machine = reading();
    assert_eq!(
        machine.step(
            SessionInput::ReadFinished {
                generation: 1,
                result: Err(SessionReadError::Transport {
                    message: "HTTP request failed with status 502.".to_owned(),
                }),
            },
            3
        ),
        []
    );
    assert!(matches!(
        machine.sync(),
        TranscriptSyncState::SyncError { message } if message == "HTTP request failed with status 502."
    ));
}
