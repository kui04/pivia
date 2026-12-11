use pie_client::EpochMs;
use pie_client::engine::catalog::CatalogState;
use pie_protocol::ids::SessionId;
use pie_protocol::workspace::{CatalogSnapshot, SessionRuntimeState, SessionSummary};

fn session(id: &str, created_at_ms: i64) -> SessionSummary {
    SessionSummary {
        attached_clients: 0,
        created_at_ms,
        cwd: "/home/user/project".to_owned(),
        first_message: format!("message of {id}"),
        id: SessionId::parse(id).expect("session id"),
        name: None,
        runtime_state: SessionRuntimeState::Idle,
    }
}

fn ids(state: &CatalogState) -> Vec<String> {
    state
        .sessions()
        .iter()
        .map(|session| session.id.to_string())
        .collect()
}

#[test]
fn a_snapshot_replaces_every_row_and_records_its_time() {
    let mut state = CatalogState::default();
    state.upsert(session("s0", 0));

    state.replace(CatalogSnapshot {
        sessions: vec![session("s2", 2_000), session("s1", 1_000)],
        updated_at_ms: 42,
    });

    assert_eq!(ids(&state), ["s2", "s1"]);
    assert_eq!(state.updated_at_ms(), Some(EpochMs(42)));
}

#[test]
fn an_upsert_replaces_a_row_in_place_and_puts_a_new_row_first() {
    let mut state = CatalogState::default();
    state.replace(CatalogSnapshot {
        sessions: vec![session("s2", 2_000), session("s1", 1_000)],
        updated_at_ms: 42,
    });

    let mut renamed = session("s1", 1_000);
    renamed.name = Some("Renamed".to_owned());
    renamed.runtime_state = SessionRuntimeState::Streaming;
    state.upsert(renamed);
    assert_eq!(ids(&state), ["s2", "s1"]);
    assert_eq!(state.sessions()[1].name.as_deref(), Some("Renamed"));
    assert_eq!(state.updated_at_ms(), Some(EpochMs(42)));

    state.upsert(session("s3", 3_000));
    assert_eq!(ids(&state), ["s3", "s2", "s1"]);
}

#[test]
fn a_remove_drops_only_the_named_row() {
    let mut state = CatalogState::default();
    state.replace(CatalogSnapshot {
        sessions: vec![session("s2", 2_000), session("s1", 1_000)],
        updated_at_ms: 42,
    });

    state.remove(&SessionId::parse("s2").expect("session id"));
    assert_eq!(ids(&state), ["s1"]);

    // Removing an unknown id leaves the catalog as it is.
    state.remove(&SessionId::parse("s9").expect("session id"));
    assert_eq!(ids(&state), ["s1"]);
}
