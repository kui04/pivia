//! Parity with `packages/web/src/core/cache/core/transcript.test.ts` and the size estimate in `codec.test.ts`.

use std::num::NonZeroU32;
use std::sync::Arc;

use pie_client::EpochMs;
use pie_client::cache::eviction::{
    CacheBudget, EvictionCandidate, SessionKey, plan_session_eviction,
};
use pie_client::cache::{
    ApplyResult, CachedTranscript, CursorMismatch, EntryTail, InlineTranscript, SessionMeta,
    SessionResumeCursor, estimate_entries_bytes, estimate_entry_bytes, reduce_transcript,
};
use pie_protocol::ids::{HostId, SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::pi_sdk::SessionEntry;
use pie_protocol::session::{SessionEntries, SessionTranscript, SessionTranscriptMode};
use serde_json::json;

fn entry(id: &str, text: &str) -> SessionEntry {
    SessionEntry::from(json!({
        "id": id,
        "message": { "content": text, "role": "user", "timestamp": 1000 },
        "parentId": null,
        "timestamp": "2026-01-01T00:00:00.000Z",
        "type": "message",
    }))
}

fn parse_version(name: &str) -> SessionEntriesVersion {
    SessionEntriesVersion::parse(name).expect("version")
}

fn id(name: &str) -> SessionEntryId {
    SessionEntryId::parse(name).expect("id")
}

fn host(name: &str) -> HostId {
    HostId::parse(name).expect("host id")
}

fn leaf_of(entries: &[SessionEntry]) -> Option<SessionEntryId> {
    entries
        .last()
        .and_then(|entry| entry.id())
        .and_then(|id| SessionEntryId::parse(id).ok())
}

/// The inline slice that a transcript with these `entries` carries, as the cache receives it.
fn inline(
    version: &str,
    entries: Vec<SessionEntry>,
    mode: SessionTranscriptMode,
) -> InlineTranscript {
    let leaf_id = leaf_of(&entries);
    let transcript = SessionTranscript {
        entries: SessionEntries::Inline { data: entries },
        entries_version: parse_version(version),
        leaf_id,
        mode,
    };
    InlineTranscript::inline(transcript).expect("inline entries")
}

fn cached(version: &str, entries: Vec<SessionEntry>) -> CachedTranscript {
    let leaf_id = leaf_of(&entries);
    CachedTranscript {
        entries: entries.into_iter().map(Arc::new).collect(),
        entries_version: parse_version(version),
        leaf_id,
        updated_at_ms: EpochMs(0),
    }
}

fn ids(transcript: &CachedTranscript) -> Vec<String> {
    transcript
        .entries
        .iter()
        .map(|entry| entry.id().unwrap_or_default().to_owned())
        .collect()
}

fn applied(result: ApplyResult) -> CachedTranscript {
    match result {
        ApplyResult::Applied(applied) => applied,
        ApplyResult::CursorMismatch(reason) => panic!("unexpected mismatch: {reason:?}"),
    }
}

#[test]
fn fetch_transcripts_stay_out_of_the_cache() {
    let transcript = SessionTranscript {
        entries: SessionEntries::Fetch {},
        entries_version: parse_version("v1"),
        leaf_id: None,
        mode: SessionTranscriptMode::Full,
    };
    assert!(InlineTranscript::inline(transcript).is_none());
}

#[test]
fn cursor_pairs_the_version_with_the_last_entry_id() {
    let transcript = cached("v2", vec![entry("e1", "one"), entry("e2", "two")]);
    assert_eq!(
        transcript.cursor(),
        Some(SessionResumeCursor {
            entries_version: parse_version("v2"),
            since: id("e2"),
        })
    );
    assert_eq!(cached("v2", vec![]).cursor(), None);
    assert_eq!(cached("v2", vec![entry("", "no id")]).cursor(), None);
}

#[test]
fn full_slice_replaces_the_cached_transcript() {
    let existing = cached("v0", vec![entry("old", "old")]);
    let applied = applied(reduce_transcript(
        Some(&existing),
        inline(
            "v1",
            vec![entry("e1", "one"), entry("e2", "two")],
            SessionTranscriptMode::Full,
        ),
        EpochMs(200),
    ));
    assert_eq!(ids(&applied), ["e1", "e2"]);
    assert_eq!(applied.entries_version, parse_version("v1"));
    assert_eq!(applied.leaf_id, Some(id("e2")));
    assert_eq!(applied.updated_at_ms, EpochMs(200));
    assert_eq!(applied.cursor().map(|cursor| cursor.since), Some(id("e2")));
}

#[test]
fn full_empty_slice_leaves_no_cursor() {
    let applied = applied(reduce_transcript(
        None,
        inline("v1", vec![], SessionTranscriptMode::Full),
        EpochMs(50),
    ));
    assert_eq!(applied.entries, Vec::new());
    assert_eq!(applied.leaf_id, None);
    assert_eq!(applied.updated_at_ms, EpochMs(50));
    assert_eq!(applied.cursor(), None);
}

#[test]
fn appended_slice_without_a_base_is_a_mismatch() {
    let result = reduce_transcript(
        None,
        inline(
            "v1",
            vec![entry("e2", "two")],
            SessionTranscriptMode::Appended,
        ),
        EpochMs(100),
    );
    assert_eq!(
        result,
        ApplyResult::CursorMismatch(CursorMismatch::MissingBase)
    );
}

#[test]
fn appended_slice_with_another_version_is_a_mismatch() {
    let base = cached("v1", vec![entry("e1", "one")]);
    let result = reduce_transcript(
        Some(&base),
        inline(
            "v2",
            vec![entry("e2", "two")],
            SessionTranscriptMode::Appended,
        ),
        EpochMs(200),
    );
    assert_eq!(
        result,
        ApplyResult::CursorMismatch(CursorMismatch::EntriesVersionChanged)
    );
}

#[test]
fn appended_slice_deduplicates_against_the_base_and_the_slice() {
    let base = cached("v1", vec![entry("e1", "one"), entry("e2", "two")]);
    let applied = applied(reduce_transcript(
        Some(&base),
        inline(
            "v1",
            vec![
                entry("e2", "duplicate"),
                entry("e3", "three"),
                entry("e3", "dup-in-slice"),
            ],
            SessionTranscriptMode::Appended,
        ),
        EpochMs(300),
    ));
    assert_eq!(ids(&applied), ["e1", "e2", "e3"]);
    assert_eq!(applied.entries_version, parse_version("v1"));
    assert_eq!(applied.leaf_id, Some(id("e3")));
    assert_eq!(applied.updated_at_ms, EpochMs(300));
    assert_eq!(applied.cursor().map(|cursor| cursor.since), Some(id("e3")));
}

#[test]
fn appended_slice_without_new_entries_keeps_the_entries() {
    let base = cached("v1", vec![entry("e1", "one")]);
    let applied = applied(reduce_transcript(
        Some(&base),
        inline(
            "v1",
            vec![entry("e1", "one")],
            SessionTranscriptMode::Appended,
        ),
        EpochMs(400),
    ));
    assert_eq!(ids(&applied), ["e1"]);
    assert_eq!(applied.updated_at_ms, EpochMs(400));
}

#[test]
fn entries_without_an_id_are_always_added() {
    let base = cached("v1", vec![entry("e1", "one")]);
    let applied = applied(reduce_transcript(
        Some(&base),
        inline(
            "v1",
            vec![entry("", "no id"), entry("", "another no id")],
            SessionTranscriptMode::Appended,
        ),
        EpochMs(500),
    ));
    assert_eq!(applied.entries.len(), 3);
    assert_eq!(applied.cursor(), None);
}

#[test]
fn estimates_utf8_bytes() {
    // `{"id":"abcd"}` is 13 ASCII bytes; `{"id":"中文测试"}` has 4 characters of 3 bytes.
    assert_eq!(
        estimate_entry_bytes(&SessionEntry::from(json!({ "id": "abcd" }))),
        13
    );
    assert_eq!(
        estimate_entry_bytes(&SessionEntry::from(json!({ "id": "中文测试" }))),
        21
    );
    let entries = [
        Arc::new(SessionEntry::from(json!({ "id": "abcd" }))),
        Arc::new(SessionEntry::from(json!({ "id": "中文测试" }))),
    ];
    assert_eq!(estimate_entries_bytes(&entries), 34);
}

fn candidate(
    host_id: &str,
    session_id: &str,
    last_accessed_at_ms: i64,
    approx_bytes: usize,
) -> EvictionCandidate {
    EvictionCandidate {
        approx_bytes,
        host_id: HostId::parse(host_id).expect("host id"),
        last_accessed_at_ms: EpochMs(last_accessed_at_ms),
        session_id: SessionId::parse(session_id).expect("session id"),
    }
}

fn key(host_id: &str, session_id: &str) -> SessionKey {
    SessionKey {
        host_id: HostId::parse(host_id).expect("host id"),
        session_id: SessionId::parse(session_id).expect("session id"),
    }
}

fn plan(
    candidates: &[((&str, &str), i64, usize)],
    budget: CacheBudget,
    pinned: &[(&str, &str)],
) -> Vec<String> {
    let candidates: Vec<EvictionCandidate> = candidates
        .iter()
        .map(|((host_id, session_id), at, bytes)| candidate(host_id, session_id, *at, *bytes))
        .collect();
    let pinned: Vec<SessionKey> = pinned
        .iter()
        .map(|(host_id, session_id)| key(host_id, session_id))
        .collect();
    plan_session_eviction(&candidates, budget, &pinned)
        .into_iter()
        .map(
            |SessionKey {
                 host_id,
                 session_id,
             }| format!("{host_id}/{session_id}"),
        )
        .collect()
}

const BUDGET: CacheBudget = CacheBudget {
    max_sessions: 3,
    max_total_bytes: 500,
};

#[test]
fn stays_within_budget_keeps_every_session() {
    assert_eq!(
        plan(
            &[(("h1", "s1"), 10, 200), (("h1", "s2"), 20, 300)],
            BUDGET,
            &[]
        ),
        Vec::<String>::new()
    );
}

#[test]
fn evicts_the_oldest_sessions_over_the_session_limit() {
    let plan = plan(
        &[
            (("h1", "s2"), 20, 50),
            (("h1", "s1"), 10, 50),
            (("h1", "s4"), 40, 50),
            (("h1", "s3"), 30, 50),
        ],
        BUDGET,
        &[],
    );
    assert_eq!(plan, ["h1/s1"]);
}

#[test]
fn evicts_the_oldest_sessions_until_the_byte_budget_is_met() {
    let plan = plan(
        &[
            (("h1", "s1"), 10, 300),
            (("h1", "s2"), 20, 250),
            (("h1", "s3"), 30, 200),
        ],
        BUDGET,
        &[],
    );
    assert_eq!(plan, ["h1/s1"]);
}

#[test]
fn breaks_equal_times_by_host_then_session() {
    let plan = plan(
        &[
            (("h2", "s1"), 10, 100),
            (("h1", "s2"), 10, 100),
            (("h1", "s1"), 10, 100),
            (("h3", "s1"), 20, 100),
        ],
        CacheBudget {
            max_sessions: 2,
            max_total_bytes: 1000,
        },
        &[],
    );
    assert_eq!(plan, ["h1/s1", "h1/s2"]);
}

#[test]
fn keeps_pinned_sessions_and_evicts_the_next_oldest() {
    let plan = plan(
        &[
            (("h1", "s1"), 10, 300),
            (("h2", "s1"), 20, 300),
            (("h1", "s2"), 30, 150),
        ],
        BUDGET,
        &[("h1", "s1")],
    );
    assert_eq!(plan, ["h2/s1"]);
}

#[test]
fn keeps_everything_when_every_session_is_pinned() {
    assert_eq!(
        plan(&[(("h1", "s1"), 10, 600)], BUDGET, &[("h1", "s1")]),
        Vec::<String>::new()
    );
}

#[test]
fn eviction_byte_sum_does_not_overflow_usize() {
    let plan = plan(
        &[(("h1", "s1"), 10, usize::MAX), (("h1", "s2"), 20, 100)],
        CacheBudget {
            max_sessions: 10,
            max_total_bytes: 1_000,
        },
        &[],
    );
    assert_eq!(plan, ["h1/s1"]);
}

#[test]
fn meta_names_the_last_entry_or_reports_no_entries() {
    let empty = cached("v1", vec![]);
    let meta = SessionMeta::from_transcript(
        host("h1"),
        SessionId::parse("s1").expect("session id"),
        &empty,
        EpochMs(100),
    )
    .expect("an empty transcript is stored");
    assert_eq!(meta.tail, EntryTail::Empty);
    assert_eq!(meta.approx_bytes, 0);
    assert_eq!(meta.last_accessed_at_ms, EpochMs(100));

    let filled = cached("v1", vec![entry("e1", "one"), entry("e2", "two")]);
    let meta = SessionMeta::from_transcript(
        host("h1"),
        SessionId::parse("s1").expect("session id"),
        &filled,
        EpochMs(100),
    )
    .expect("a transcript with ids is stored");
    assert_eq!(
        meta.tail,
        EntryTail::Last {
            count: NonZeroU32::new(2).expect("non-zero"),
            id: id("e2"),
        }
    );
    assert_eq!(meta.approx_bytes, estimate_entries_bytes(&filled.entries));
    assert_eq!(meta.leaf_id, Some(id("e2")));

    let unnamed = cached("v1", vec![entry("e1", "one"), entry("", "no id")]);
    assert!(
        SessionMeta::from_transcript(
            host("h1"),
            SessionId::parse("s1").expect("session id"),
            &unnamed,
            EpochMs(100),
        )
        .is_none()
    );
}
