use pie_client::core::ws::ConnectionState;
use pie_client::core::{CoreEffect, CoreInput, DriverCore};
use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::pi_sdk::SessionEntry;
use pie_protocol::session::{SessionEntries, SessionTranscript, SessionTranscriptMode};
use serde_json::json;

fn session_id() -> SessionId {
    SessionId::parse("s1").expect("session id")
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

/// A `session:snapshot` frame carrying `ids` as the whole transcript.
fn snapshot_frame(ids: &[&str]) -> String {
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
        "type": "session:snapshot",
        "sessionId": "s1",
        "snapshot": {
            "config": { "models": [], "skills": [], "slashCommands": [] },
            "liveMessage": null,
            "pendingUiRequests": [],
            "sessionId": "s1",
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
        },
    })
    .to_string()
}

fn entry_ids(core: &DriverCore) -> Vec<String> {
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

fn sent(effects: &[CoreEffect]) -> Vec<&str> {
    effects
        .iter()
        .filter_map(|effect| match effect {
            CoreEffect::SendFrame(frame) => Some(frame.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn connecting_opens_one_socket_and_reports_the_state() {
    let mut core = DriverCore::default();
    let effects = core.step(CoreInput::Connect, 0);
    assert_eq!(
        effects,
        [
            CoreEffect::ConnectionChanged(ConnectionState::Connecting),
            CoreEffect::OpenSocket { generation: 0 },
        ]
    );
    assert_eq!(core.connection(), ConnectionState::Connecting);

    // A second connect while connecting changes nothing.
    assert_eq!(core.step(CoreInput::Connect, 1), []);
    assert_eq!(
        core.step(CoreInput::SocketOpened { generation: 0 }, 2),
        [CoreEffect::ConnectionChanged(ConnectionState::Open)]
    );
}

#[test]
fn opening_the_socket_attaches_the_session_the_host_asked_for() {
    let mut core = DriverCore::default();
    core.step(CoreInput::Connect, 0);

    // The intent survives the socket not being open yet.
    assert_eq!(
        core.step(
            CoreInput::Attach {
                session_id: session_id()
            },
            1
        ),
        []
    );
    assert_eq!(core.attached(), Some(&session_id()));

    let effects = core.step(CoreInput::SocketOpened { generation: 0 }, 2);
    assert_eq!(
        effects,
        [
            CoreEffect::ConnectionChanged(ConnectionState::Open),
            CoreEffect::SendFrame(
                r#"{"type":"session:attach","requestId":"req-1","sessionId":"s1"}"#.to_owned(),
            ),
        ]
    );
}

#[test]
fn a_snapshot_frame_fills_the_transcript_and_a_late_reconnect_re_attaches() {
    let mut core = DriverCore::default();
    core.step(CoreInput::Connect, 0);
    core.step(
        CoreInput::Attach {
            session_id: session_id(),
        },
        1,
    );
    core.step(CoreInput::SocketOpened { generation: 0 }, 2);
    core.step(
        CoreInput::SocketFrame {
            generation: 0,
            text: snapshot_frame(&["e1", "e2"]),
        },
        3,
    );
    assert_eq!(entry_ids(&core), ["e1", "e2"]);

    // The socket drops: the unanswered attach fails and the reconnect resumes from the cursor.
    let effects = core.step(CoreInput::SocketClosed { generation: 0 }, 4);
    assert!(matches!(
        effects.as_slice(),
        [CoreEffect::Respond { request_id, result }, CoreEffect::ConnectionChanged(ConnectionState::Reconnecting)]
            if request_id.as_str() == "req-1" && result.is_err()
    ));
    assert_eq!(
        core.step(CoreInput::Tick, 504),
        [
            CoreEffect::ConnectionChanged(ConnectionState::Connecting),
            CoreEffect::OpenSocket { generation: 1 },
        ]
        .to_vec()
    );
    let effects = core.step(CoreInput::SocketOpened { generation: 1 }, 505);
    assert_eq!(
        sent(&effects),
        [
            r#"{"type":"session:attach","entriesVersion":"v1","requestId":"req-2","sessionId":"s1","since":"e2"}"#
        ]
    );
}

#[test]
fn a_catalog_snapshot_frame_replaces_the_rows() {
    let mut core = DriverCore::default();
    core.step(CoreInput::Connect, 0);
    core.step(CoreInput::SocketOpened { generation: 0 }, 1);

    let effects = core.step(
        CoreInput::SocketFrame {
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
        2,
    );
    assert_eq!(effects, [CoreEffect::CatalogChanged]);
    assert_eq!(core.catalog().updated_at_ms(), Some(7));
    assert_eq!(core.catalog().sessions().len(), 1);
}

#[test]
fn a_ui_request_frame_is_a_notification() {
    let mut core = DriverCore::default();
    core.step(CoreInput::Connect, 0);
    core.step(CoreInput::SocketOpened { generation: 0 }, 1);

    let effects = core.step(
        CoreInput::SocketFrame {
            generation: 0,
            text: json!({
                "type": "session:ui-request",
                "request": { "id": "d1", "method": "confirm", "payload": {} },
                "sessionId": "s1",
            })
            .to_string(),
        },
        2,
    );
    assert!(matches!(
        effects.as_slice(),
        [CoreEffect::Notification(message)]
            if matches!(message.as_ref(), pie_protocol::ws::WsServerMessage::SessionUiRequest { .. })
    ));
}

#[test]
fn the_disconnect_closes_the_socket_and_ends_the_pending_requests() {
    let mut core = DriverCore::default();
    core.step(CoreInput::Connect, 0);
    core.step(
        CoreInput::Attach {
            session_id: session_id(),
        },
        1,
    );
    core.step(CoreInput::SocketOpened { generation: 0 }, 2);

    let effects = core.step(CoreInput::Disconnect, 3);
    assert!(effects.contains(&CoreEffect::CloseSocket {
        code: 1000,
        reason: "Client disconnected",
    }));
    assert!(effects.contains(&CoreEffect::ConnectionChanged(ConnectionState::Closed)));
    assert_eq!(core.connection(), ConnectionState::Closed);
    assert_eq!(core.attached(), Some(&session_id()));
}
