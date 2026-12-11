use pie_client::engine::session::SessionReadError;
use pie_client::engine::ws::ConnectionState;
use pie_client::engine::{Engine, EngineEffect, EngineInput, EngineRequest};
use pie_client::{ClockTime, EpochMs, ErrorKind, MonotonicMs};
use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::pi_sdk::SessionEntry;
use pie_protocol::session::{SessionEntries, SessionTranscript, SessionTranscriptMode};
use pie_protocol::ws::{WsErrorCode, WsServerMessage};
use serde_json::json;

fn clock(t: u64) -> ClockTime {
    ClockTime {
        monotonic_ms: MonotonicMs(t),
        epoch_ms: EpochMs(i64::try_from(t).expect("test timestamp")),
    }
}

fn sid(id: &str) -> SessionId {
    SessionId::parse(id).expect("session id")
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

fn snapshot_value(session_id: &str, ids: &[&str]) -> serde_json::Value {
    let entries: Vec<SessionEntry> = ids.iter().map(|id| entry(id)).collect();
    let transcript = SessionTranscript {
        entries: SessionEntries::Inline { data: entries },
        entries_version: SessionEntriesVersion::parse("v1").expect("entries version"),
        leaf_id: ids
            .last()
            .map(|id| SessionEntryId::parse(*id).expect("entry id")),
        mode: SessionTranscriptMode::Full,
    };
    json!({
        "config": { "models": [], "skills": [], "slashCommands": [] },
        "liveMessage": null,
        "pendingUiRequests": [],
        "sessionId": session_id,
        "state": {
            "autoCompactionEnabled": true,
            "contextUsage": null,
            "followUpMessages": [],
            "followUpMode": "one-at-a-time",
            "isCompacting": false,
            "isStreaming": false,
            "model": null,
            "steeringMessages": [],
            "steeringMode": "all",
            "thinkingLevel": "off",
        },
        "transcript": transcript,
        "ui": { "statuses": [], "title": null, "widgets": [] },
    })
}

/// A `session:snapshot` push frame carrying `ids` as the whole transcript.
fn snapshot_frame(session_id: &str, ids: &[&str]) -> String {
    json!({
        "type": "session:snapshot",
        "sessionId": session_id,
        "snapshot": snapshot_value(session_id, ids),
    })
    .to_string()
}

/// A `session:attached` reply frame for `request_id`.
fn attached_frame(request_id: &str, session_id: &str, ids: &[&str]) -> String {
    json!({
        "type": "session:attached",
        "requestId": request_id,
        "snapshot": snapshot_value(session_id, ids),
    })
    .to_string()
}

fn entry_ids(core: &Engine) -> Vec<String> {
    core.session()
        .transcript()
        .map_or_else(Vec::new, |transcript| {
            transcript
                .entries
                .iter()
                .filter_map(|entry| entry.id().map(ToOwned::to_owned))
                .collect()
        })
}

fn sent(effects: &[EngineEffect]) -> Vec<&str> {
    effects
        .iter()
        .filter_map(|effect| match effect {
            EngineEffect::SendFrame(frame) => Some(frame.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn connecting_opens_one_socket_and_reports_the_state() {
    let mut core = Engine::default();
    let effects = core.step(EngineInput::Connect, clock(0));
    assert_eq!(
        effects,
        [
            EngineEffect::ConnectionChanged(ConnectionState::Connecting),
            EngineEffect::OpenSocket { generation: 0 },
        ]
    );
    assert_eq!(core.connection(), ConnectionState::Connecting);

    // A second connect while connecting changes nothing.
    assert_eq!(core.step(EngineInput::Connect, clock(1)), []);
    assert_eq!(
        core.step(EngineInput::SocketOpened { generation: 0 }, clock(2)),
        [EngineEffect::ConnectionChanged(ConnectionState::Open)]
    );
}

#[test]
fn opening_the_socket_attaches_the_session_the_host_asked_for() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));

    // The intent survives the socket not being open yet.
    assert_eq!(
        core.step(
            EngineInput::Attach {
                session_id: sid("s1"),
                cached: None,
            },
            clock(1)
        ),
        []
    );
    assert_eq!(core.attached(), Some(&sid("s1")));

    let effects = core.step(EngineInput::SocketOpened { generation: 0 }, clock(2));
    assert_eq!(
        effects,
        [
            EngineEffect::ConnectionChanged(ConnectionState::Open),
            EngineEffect::SendFrame(
                r#"{"type":"session:attach","requestId":"req-1","sessionId":"s1"}"#.to_owned(),
            ),
        ]
    );
}

#[test]
fn attached_reply_fills_transcript_emits_snapshot_and_reconnect_resumes() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(
        EngineInput::Attach {
            session_id: sid("s1"),
            cached: None,
        },
        clock(1),
    );
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(2));

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: attached_frame("req-1", "s1", &["e1", "e2"]),
        },
        clock(3),
    );
    assert!(
        effects.iter().any(
            |e| matches!(e, EngineEffect::SessionSnapshot(meta) if meta.session_id == sid("s1"))
        )
    );
    assert!(effects.contains(&EngineEffect::TranscriptChanged));
    // Internal attach replies must not leak to caller `Respond`.
    assert!(
        !effects
            .iter()
            .any(|e| matches!(e, EngineEffect::Respond { .. }))
    );
    assert_eq!(entry_ids(&core), ["e1", "e2"]);

    // The socket drops and reconnects from the cached cursor.
    let effects = core.step(EngineInput::SocketClosed { generation: 0 }, clock(4));
    assert_eq!(
        effects,
        [EngineEffect::ConnectionChanged(
            ConnectionState::Reconnecting
        )]
    );
    assert_eq!(
        core.step(EngineInput::Tick, clock(504)),
        [
            EngineEffect::ConnectionChanged(ConnectionState::Connecting),
            EngineEffect::OpenSocket { generation: 1 },
        ]
    );
    let effects = core.step(EngineInput::SocketOpened { generation: 1 }, clock(505));
    assert_eq!(
        sent(&effects),
        [
            r#"{"type":"session:attach","entriesVersion":"v1","requestId":"req-2","sessionId":"s1","since":"e2"}"#
        ]
    );
}

#[test]
fn switching_sessions_detaches_old_resets_transcript_and_filters_stale_pushes() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(1));
    core.step(
        EngineInput::Attach {
            session_id: sid("s1"),
            cached: None,
        },
        clock(2),
    );
    core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: attached_frame("req-1", "s1", &["e1"]),
        },
        clock(3),
    );
    assert_eq!(entry_ids(&core), ["e1"]);

    // Switching to s2 detaches s1, resets transcript, and attaches s2.
    let effects = core.step(
        EngineInput::Attach {
            session_id: sid("s2"),
            cached: None,
        },
        clock(4),
    );
    assert_eq!(core.attached(), Some(&sid("s2")));
    assert_eq!(entry_ids(&core), Vec::<String>::new());
    assert!(effects.contains(&EngineEffect::TranscriptChanged));
    assert_eq!(
        sent(&effects),
        [
            r#"{"type":"session:detach","requestId":"req-2","sessionId":"s1"}"#,
            r#"{"type":"session:attach","requestId":"req-3","sessionId":"s2"}"#,
        ]
    );

    // Pushes for s1 are dropped while attached to s2.
    assert_eq!(
        core.step(
            EngineInput::SocketFrame {
                generation: 0,
                text: snapshot_frame("s1", &["stale"]),
            },
            clock(5),
        ),
        []
    );
    assert_eq!(
        core.step(
            EngineInput::SocketFrame {
                generation: 0,
                text: json!({
                    "type": "session:ui-request",
                    "request": { "id": "d1", "method": "confirm", "payload": {} },
                    "sessionId": "s1",
                })
                .to_string(),
            },
            clock(6),
        ),
        []
    );

    // Stale TranscriptRead for s1 is ignored without emitting TranscriptChanged.
    assert_eq!(
        core.step(
            EngineInput::TranscriptRead {
                session_id: sid("s1"),
                generation: 1,
                result: Err(SessionReadError::NotAttached),
            },
            clock(7),
        ),
        []
    );
}

#[test]
fn caller_requests_answer_once_and_session_created_updates_attached_session() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(1));

    let queued = core
        .request(
            EngineRequest::Create {
                cwd: "/home/user".to_owned(),
            },
            MonotonicMs(2),
        )
        .expect("open");
    assert_eq!(queued.request_id.as_str(), "req-1");

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "session:created",
                "requestId": "req-1",
                "snapshot": snapshot_value("s9", &["e1"]),
            })
            .to_string(),
        },
        clock(3),
    );
    assert_eq!(core.attached(), Some(&sid("s9")));
    assert_eq!(entry_ids(&core), ["e1"]);
    assert!(
        effects
            .iter()
            .any(|e| matches!(e, EngineEffect::Respond { request_id, result: Ok(_) } if request_id.as_str() == "req-1"))
    );
    assert!(
        !effects
            .iter()
            .any(|e| matches!(e, EngineEffect::Notification(_)))
    );
}

#[test]
fn internal_attach_not_found_clears_intent_and_emits_attach_failed() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(1));
    core.step(
        EngineInput::Attach {
            session_id: sid("missing"),
            cached: None,
        },
        clock(2),
    );

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "ws:error",
                "code": "not_found",
                "message": "no such session",
                "requestId": "req-1",
            })
            .to_string(),
        },
        clock(3),
    );
    assert_eq!(core.attached(), None);
    assert!(matches!(
        effects.as_slice(),
        [EngineEffect::AttachFailed { session_id, error }]
            if session_id == &sid("missing")
                && error.kind() == &ErrorKind::WsError { code: WsErrorCode::NotFound }
    ));
}

#[test]
fn session_replaced_and_session_closed_update_attachment_state() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(1));
    core.step(
        EngineInput::Attach {
            session_id: sid("s1"),
            cached: None,
        },
        clock(2),
    );
    core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: attached_frame("req-1", "s1", &["e1"]),
        },
        clock(3),
    );

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "session:replaced",
                "sessionId": "s1",
                "nextSessionId": "s2",
            })
            .to_string(),
        },
        clock(4),
    );
    assert_eq!(core.attached(), Some(&sid("s2")));
    assert_eq!(entry_ids(&core), Vec::<String>::new());
    assert!(effects.contains(&EngineEffect::TranscriptChanged));

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "session:closed",
                "sessionId": "s2",
                "message": "runtime stopped",
            })
            .to_string(),
        },
        clock(5),
    );
    assert_eq!(core.attached(), None);
    assert!(effects.iter().any(|e| matches!(
        e,
        EngineEffect::Notification(msg) if matches!(msg.as_ref(), WsServerMessage::SessionClosed { .. })
    )));
}

#[test]
fn a_catalog_snapshot_frame_replaces_the_rows() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(1));

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "catalog:snapshot",
                "snapshot": {
                    "sessions": [{
                        "attachedClients": 0,
                        "createdAtMs": 1_000,
                        "cwd": "/home/user",
                        "firstMessage": "hello",
                        "id": "s1",
                        "name": null,
                        "runtimeState": "idle",
                    }],
                    "updatedAtMs": 7,
                },
            })
            .to_string(),
        },
        clock(2),
    );
    assert_eq!(effects, [EngineEffect::CatalogChanged]);
    assert_eq!(core.catalog().updated_at_ms(), Some(EpochMs(7)));
    assert_eq!(core.catalog().sessions().len(), 1);
}

#[test]
fn a_ui_request_frame_for_the_attached_session_is_a_notification() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(
        EngineInput::Attach {
            session_id: sid("s1"),
            cached: None,
        },
        clock(0),
    );
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(1));

    let effects = core.step(
        EngineInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "session:ui-request",
                "request": { "id": "d1", "method": "confirm", "payload": {} },
                "sessionId": "s1",
            })
            .to_string(),
        },
        clock(2),
    );
    assert!(matches!(
        effects.as_slice(),
        [EngineEffect::Notification(message)]
            if matches!(message.as_ref(), WsServerMessage::SessionUiRequest { .. })
    ));
}

#[test]
fn the_disconnect_closes_the_socket_and_keeps_attach_intent() {
    let mut core = Engine::default();
    core.step(EngineInput::Connect, clock(0));
    core.step(
        EngineInput::Attach {
            session_id: sid("s1"),
            cached: None,
        },
        clock(1),
    );
    core.step(EngineInput::SocketOpened { generation: 0 }, clock(2));

    let effects = core.step(EngineInput::Disconnect, clock(3));
    assert!(effects.contains(&EngineEffect::CloseSocket {
        generation: 0,
        code: 1000,
        reason: "Client disconnected",
    }));
    assert!(effects.contains(&EngineEffect::ConnectionChanged(ConnectionState::Closed)));
    assert!(
        !effects
            .iter()
            .any(|e| matches!(e, EngineEffect::Respond { .. }))
    );
    assert_eq!(core.connection(), ConnectionState::Closed);
    assert_eq!(core.attached(), Some(&sid("s1")));
}
