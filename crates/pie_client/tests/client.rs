use std::num::NonZeroU64;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll, Wake, Waker};

use pie_client::core::session::TranscriptSyncState;
use pie_client::core::ws::{ConnectionState, WsConfig};
use pie_client::http::{HttpClient, HttpResponse};
use pie_client::transport::fake::{FakeClock, FakeHttpTransport, FakeWsHandle, FakeWsTransport};
use pie_client::transport::{
    BoxFuture, WsConnectFuture, WsConnectRequest, WsConnection, WsEvent, WsSink, WsStream,
    WsTransport,
};
use pie_client::{AuthToken, ClientError, ClientEvent, ErrorKind, HostAddr, PieClient};
use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::pi_sdk::SessionEntry;
use pie_protocol::session::{
    SessionCommand, SessionCommandResponse, SessionEntries, SessionTranscript,
    SessionTranscriptMode, SessionUiResponse,
};
use pie_protocol::ws::{WsClientMessage, WsErrorCode};
use pie_protocol::{WS_AUTH_TOKEN_PROTOCOL_PREFIX, WS_SUBPROTOCOL};
use serde_json::{Value, json};

struct CountingWake(AtomicUsize);

impl Wake for CountingWake {
    fn wake(self: Arc<Self>) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

fn counting_waker() -> (Arc<CountingWake>, Waker) {
    let counter = Arc::new(CountingWake(AtomicUsize::new(0)));
    let waker = Waker::from(Arc::clone(&counter));
    (counter, waker)
}

fn poll_once<F: Future>(future: Pin<&mut F>) -> Poll<F::Output> {
    let mut cx = Context::from_waker(Waker::noop());
    future.poll(&mut cx)
}

fn poll_with<F: Future>(future: Pin<&mut F>, waker: &Waker) -> Poll<F::Output> {
    let mut cx = Context::from_waker(waker);
    future.poll(&mut cx)
}

fn host() -> HostAddr {
    HostAddr::parse("https://pie.example.com").expect("valid host")
}

fn token(raw: &str) -> AuthToken {
    AuthToken::parse(raw).expect("valid token")
}

fn sid(raw: &str) -> SessionId {
    SessionId::parse(raw).expect("valid session id")
}

fn json_response(status: u16, body: &Value) -> HttpResponse {
    HttpResponse {
        status,
        status_text: None,
        headers: vec![("content-type".to_owned(), "application/json".to_owned())],
        body: body.to_string(),
    }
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

fn transcript_inline(
    version: &str,
    ids: &[&str],
    mode: SessionTranscriptMode,
) -> SessionTranscript {
    let entries: Vec<SessionEntry> = ids.iter().map(|id| entry(id)).collect();
    SessionTranscript {
        entries: SessionEntries::Inline { data: entries },
        entries_version: SessionEntriesVersion::parse(version).expect("entries version"),
        leaf_id: ids
            .last()
            .map(|id| SessionEntryId::parse(*id).expect("entry id")),
        mode,
    }
}

fn snapshot_value(session_id: &str, ids: &[&str]) -> Value {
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
        "transcript": transcript_inline("v1", ids, SessionTranscriptMode::Full),
        "ui": { "statuses": [], "title": null, "widgets": [] },
    })
}

fn parse_client_frame(frame: &str) -> WsClientMessage {
    serde_json::from_str(frame).expect("valid client frame")
}

fn push_fetch_overflow(sock: &FakeWsHandle, session_id: &str, version: &str, leaf_id: &str) {
    sock.push_server_text(
        json!({
            "type": "session:transcript",
            "sessionId": session_id,
            "transcript": {
                "entries": { "mode": "fetch" },
                "entriesVersion": version,
                "leafId": leaf_id,
                "mode": "full",
            },
        })
        .to_string(),
    );
}

fn connect_and_attach<F: Future<Output = ()>>(
    client: &PieClient<FakeHttpTransport>,
    mut run: Pin<&mut F>,
    sock: &FakeWsHandle,
    session_id: &str,
    ids: &[&str],
) {
    client.connect();
    client.attach_session(sid(session_id), None);
    assert!(poll_once(run.as_mut()).is_pending());
    let attach_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionAttach { request_id, .. } => request_id,
        other => panic!("expected session:attach, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "session:attached",
            "requestId": attach_id,
            "snapshot": snapshot_value(session_id, ids),
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
}

fn transcript_ids(client: &PieClient<FakeHttpTransport>) -> Vec<String> {
    client.transcript().map_or_else(Vec::new, |cached| {
        cached
            .entries
            .iter()
            .filter_map(|entry| entry.as_value().get("id").and_then(Value::as_str))
            .map(str::to_owned)
            .collect()
    })
}

#[test]
fn connect_sends_subprotocols_and_receives_catalog_snapshot() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws.clone(), clock)
        .host(host())
        .token(token("secret_tok_1"))
        .build();
    let mut run = Box::pin(driver.run());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Open);

    let reqs = ws.connect_requests();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].url(), "wss://pie.example.com/ws");
    assert_eq!(
        reqs[0].expose_subprotocols(),
        vec![
            WS_SUBPROTOCOL.to_owned(),
            format!("{WS_AUTH_TOKEN_PROTOCOL_PREFIX}secret_tok_1"),
        ]
    );

    sock.push_server_text(
        json!({
            "type": "catalog:snapshot",
            "snapshot": {
                "sessions": [{
                    "attachedClients": 0,
                    "createdAtMs": 1_000,
                    "cwd": "/repo",
                    "firstMessage": "hello",
                    "id": "s1",
                    "name": "Alpha",
                    "runtimeState": "idle",
                }],
                "updatedAtMs": 2_000,
            },
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.catalog().sessions().len(), 1);
    assert!(client.drain_events().contains(&ClientEvent::CatalogChanged));
}

#[test]
fn typed_ws_requests_create_command_and_ui_response() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());
    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());

    let mut create_fut = Box::pin(client.create_session("/repo"));
    assert!(poll_once(create_fut.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    let create_req_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionCreate { request_id, cwd } => {
            assert_eq!(cwd, "/repo");
            request_id
        }
        other => panic!("expected session:create, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "session:created",
            "requestId": create_req_id,
            "snapshot": snapshot_value("s1", &["e1"]),
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    let created = match poll_once(create_fut.as_mut()) {
        Poll::Ready(Ok(snapshot)) => snapshot,
        other => panic!("expected created snapshot, got {other:?}"),
    };
    assert_eq!(created.session_id, sid("s1"));
    assert_eq!(client.attached(), Some(sid("s1")));
    assert_eq!(transcript_ids(&client), vec!["e1"]);

    let mut cmd_fut = Box::pin(client.send_session_command(sid("s1"), SessionCommand::Abort {}));
    assert!(poll_once(cmd_fut.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    let cmd_req_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionCommand { request_id, .. } => request_id,
        other => panic!("expected session:command, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "session:command-result",
            "requestId": cmd_req_id,
            "sessionId": "s1",
            "result": { "type": "abort" },
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    let cmd_outcome = match poll_once(cmd_fut.as_mut()) {
        Poll::Ready(Ok(outcome)) => outcome,
        other => panic!("expected command result, got {other:?}"),
    };
    assert_eq!(cmd_outcome, SessionCommandResponse::Abort {});

    let mut ui_fut = Box::pin(client.send_session_ui_response(
        sid("s1"),
        SessionUiResponse::Cancelled {
            id: "dlg-1".to_owned(),
        },
    ));
    assert!(poll_once(ui_fut.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    let ui_req_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionUiResponse { request_id, .. } => request_id,
        other => panic!("expected session:ui-response, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "session:ui-response-result",
            "requestId": ui_req_id,
            "sessionId": "s1",
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(poll_once(ui_fut.as_mut()), Poll::Ready(Ok(()))));
}

#[test]
fn request_not_connected_timeout_ws_error_and_protocol_mismatch() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws, clock.clone())
        .host(host())
        .build();
    let mut run = Box::pin(driver.run());

    let mut disconnected_req = Box::pin(client.create_session("/repo"));
    assert!(poll_once(disconnected_req.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        poll_once(disconnected_req.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::NotConnected
    ));

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());

    let mut timed_out = Box::pin(client.create_session("/repo"));
    assert!(poll_once(timed_out.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    let _ = sock.take_sent_frames();
    clock.advance_ms(30_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        poll_once(timed_out.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::Timeout
    ));
    let _ = sock.take_sent_frames();

    let mut rejected = Box::pin(client.send_session_command(sid("s1"), SessionCommand::Abort {}));
    assert!(poll_once(rejected.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    let rej_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionCommand { request_id, .. } => request_id,
        other => panic!("expected command, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "ws:error",
            "code": "rejected",
            "message": "busy",
            "requestId": rej_id,
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        poll_once(rejected.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::WsError { code: WsErrorCode::Rejected }
    ));

    let mut mismatch = Box::pin(client.create_session("/repo"));
    assert!(poll_once(mismatch.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    let mis_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionCreate { request_id, .. } => request_id,
        other => panic!("expected create, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "session:ui-response-result",
            "requestId": mis_id,
            "sessionId": "s1",
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        poll_once(mismatch.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::Protocol
    ));
}

#[test]
fn heartbeat_and_silence_timeout_reconnect_with_backoff_and_reattach() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock1 = ws.push_connect_ok();
    let sock2 = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws.clone(), clock.clone())
        .host(host())
        .ws_config(WsConfig {
            heartbeat_interval_ms: NonZeroU64::new(15_000).expect("non-zero"),
            heartbeat_timeout_ms: NonZeroU64::new(45_000).expect("non-zero"),
            reconnect_base_delay_ms: NonZeroU64::new(1_000).expect("non-zero"),
            reconnect_max_delay_ms: NonZeroU64::new(30_000).expect("non-zero"),
            request_timeout_ms: NonZeroU64::new(30_000).expect("non-zero"),
        })
        .build();
    let mut run = Box::pin(driver.run());

    connect_and_attach(&client, run.as_mut(), &sock1, "s1", &["e1"]);

    clock.advance_ms(15_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(
        parse_client_frame(&sock1.take_sent_frames()[0]),
        WsClientMessage::Heartbeat {}
    );

    clock.advance_ms(30_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Reconnecting);
    assert!(sock1.client_close().is_some());

    clock.advance_ms(1_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Open);
    assert_eq!(ws.connect_requests().len(), 2);

    match parse_client_frame(&sock2.take_sent_frames()[0]) {
        WsClientMessage::SessionAttach {
            session_id,
            since,
            entries_version,
            ..
        } => {
            assert_eq!(session_id, sid("s1"));
            assert_eq!(since, Some(SessionEntryId::parse("e1").expect("id")));
            assert_eq!(
                entries_version,
                Some(SessionEntriesVersion::parse("v1").expect("ver"))
            );
        }
        other => panic!("expected re-attach with cursor, got {other:?}"),
    }
}

#[test]
fn server_close_mid_session_fails_pending_and_reconnects_with_cursor() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock1 = ws.push_connect_ok();
    let sock2 = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws, clock.clone())
        .host(host())
        .build();
    let mut run = Box::pin(driver.run());
    connect_and_attach(&client, run.as_mut(), &sock1, "s1", &["e1"]);

    let mut req = Box::pin(client.send_session_command(sid("s1"), SessionCommand::Abort {}));
    assert!(poll_once(req.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());

    sock1.close_from_server(Some(ClientError::with_message(
        ErrorKind::Transport,
        "peer reset",
    )));
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Reconnecting);
    assert!(matches!(
        poll_once(req.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::Disconnected
    ));

    clock.advance_ms(1_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Open);
    assert!(matches!(
        parse_client_frame(&sock2.take_sent_frames()[0]),
        WsClientMessage::SessionAttach { session_id, since: Some(_), .. } if session_id == sid("s1")
    ));
}

#[test]
fn attach_switch_detach_and_stale_push_filtering() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());

    connect_and_attach(&client, run.as_mut(), &sock, "s1", &["e1"]);
    assert_eq!(transcript_ids(&client), vec!["e1"]);

    client.attach_session(sid("s2"), None);
    assert!(poll_once(run.as_mut()).is_pending());
    let sent = sock.take_sent_frames();
    assert_eq!(sent.len(), 2);
    assert!(matches!(
        parse_client_frame(&sent[0]),
        WsClientMessage::SessionDetach { session_id, .. } if session_id == sid("s1")
    ));
    let attach2 = match parse_client_frame(&sent[1]) {
        WsClientMessage::SessionAttach {
            request_id,
            session_id,
            ..
        } => {
            assert_eq!(session_id, sid("s2"));
            request_id
        }
        other => panic!("expected attach s2, got {other:?}"),
    };

    sock.push_server_text(
        json!({
            "type": "session:transcript",
            "sessionId": "s1",
            "transcript": transcript_inline("v1", &["stale"], SessionTranscriptMode::Appended),
        })
        .to_string(),
    );
    sock.push_server_text(
        json!({
            "type": "session:attached",
            "requestId": attach2,
            "snapshot": snapshot_value("s2", &["b1"]),
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.attached(), Some(sid("s2")));
    assert_eq!(transcript_ids(&client), vec!["b1"]);

    client.detach_session();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.attached(), None);
    assert!(client.transcript().is_none());
}

#[test]
fn fetch_overflow_reads_transcript_over_http_and_merges_staged_slices() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();
    let responder = http.push_pending_response();

    let (client, driver) = PieClient::builder(http, ws, clock)
        .host(host())
        .token(token("tok_fetch"))
        .build();
    let mut run = Box::pin(driver.run());

    connect_and_attach(&client, run.as_mut(), &sock, "s1", &[]);
    push_fetch_overflow(&sock, "s1", "v2", "e1");
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        client.transcript_sync(),
        TranscriptSyncState::Fetching(_)
    ));
    let req = responder.request().expect("HTTP transcript request sent");
    assert_eq!(
        req.url,
        "https://pie.example.com/api/sessions/s1/transcript"
    );

    sock.push_server_text(
        json!({
            "type": "session:transcript",
            "sessionId": "s1",
            "transcript": transcript_inline("v2", &["e2"], SessionTranscriptMode::Appended),
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());

    responder.respond(Ok(json_response(
        200,
        &serde_json::to_value(transcript_inline(
            "v2",
            &["e1"],
            SessionTranscriptMode::Full,
        ))
        .expect("serialize transcript"),
    )));
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        client.transcript_sync(),
        TranscriptSyncState::Synced
    ));
    assert_eq!(transcript_ids(&client), vec!["e1", "e2"]);
}

#[test]
fn fetch_overflow_409_triggers_reattach_and_500_sets_sync_error() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();
    http.push_ok(json_response(
        409,
        &json!({ "error": "Session not attached" }),
    ));
    http.push_ok(json_response(500, &json!({ "error": "Internal failure" })));

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());

    connect_and_attach(&client, run.as_mut(), &sock, "s1", &[]);
    push_fetch_overflow(&sock, "s1", "v2", "e1");
    assert!(poll_once(run.as_mut()).is_pending());

    let frames = sock.take_sent_frames();
    assert_eq!(frames.len(), 1);
    let reattach_id = match parse_client_frame(&frames[0]) {
        WsClientMessage::SessionAttach {
            request_id,
            session_id,
            ..
        } => {
            assert_eq!(session_id, sid("s1"));
            request_id
        }
        other => panic!("expected re-attach, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "session:attached",
            "requestId": reattach_id,
            "snapshot": snapshot_value("s1", &[]),
        })
        .to_string(),
    );
    push_fetch_overflow(&sock, "s1", "v3", "e2");
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(matches!(
        client.transcript_sync(),
        TranscriptSyncState::SyncError { .. }
    ));
}

#[test]
fn attach_failed_not_found_emits_event_and_clears_attached() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());

    client.connect();
    client.attach_session(sid("missing"), None);
    assert!(poll_once(run.as_mut()).is_pending());
    let attach_id = match parse_client_frame(&sock.take_sent_frames()[0]) {
        WsClientMessage::SessionAttach { request_id, .. } => request_id,
        other => panic!("expected attach, got {other:?}"),
    };
    sock.push_server_text(
        json!({
            "type": "ws:error",
            "code": "not_found",
            "message": "Session not found",
            "requestId": attach_id,
        })
        .to_string(),
    );
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.attached(), None);
    assert!(client.drain_events().iter().any(|ev| matches!(
        ev,
        ClientEvent::AttachFailed { session_id, error }
            if *session_id == sid("missing")
                && *error.kind() == ErrorKind::WsError { code: WsErrorCode::NotFound }
    )));
}

#[test]
fn in_flight_transcript_read_cancelled_on_switch_and_disconnect() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let sock = ws.push_connect_ok();
    let responder1 = http.push_pending_response();
    let responder2 = http.push_pending_response();

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());

    client.connect();
    client.attach_session(sid("s1"), None);
    assert!(poll_once(run.as_mut()).is_pending());
    let _ = sock.take_sent_frames();
    push_fetch_overflow(&sock, "s1", "v1", "e1");
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(responder1.request().is_some());
    assert!(!responder1.is_cancelled());

    client.attach_session(sid("s2"), None);
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(responder1.is_cancelled());

    let _ = sock.take_sent_frames();
    push_fetch_overflow(&sock, "s2", "v1", "e1");
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(responder2.request().is_some());

    client.disconnect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(responder2.is_cancelled());
}

#[test]
fn in_flight_handshake_cancelled_on_disconnect() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let pending = ws.push_connect_pending();

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Connecting);
    assert!(pending.request().is_some());
    assert!(!pending.is_cancelled());

    client.disconnect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(pending.is_cancelled());
    assert_eq!(client.connection(), ConnectionState::Closed);
}

#[test]
fn handshake_failed_auth_probe_fires_once_per_epoch_and_ignores_stale_rotation() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    ws.push_connect_error(ClientError::with_message(ErrorKind::Transport, "401 #1"));
    ws.push_connect_error(ClientError::with_message(ErrorKind::Transport, "401 #2"));
    ws.push_connect_error(ClientError::with_message(ErrorKind::Transport, "401 #3"));

    let unauthorized_calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&unauthorized_calls);

    let (client, driver) = PieClient::builder(http.clone(), ws, clock.clone())
        .host(host())
        .token(token("expired_tok"))
        .on_unauthorized(move || {
            calls_ref.fetch_add(1, Ordering::SeqCst);
        })
        .build();
    let mut run = Box::pin(driver.run());

    http.push_ok(json_response(
        200,
        &json!({ "authRequired": true, "authenticated": false }),
    ));
    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(unauthorized_calls.load(Ordering::SeqCst), 1);
    let events = client.drain_events();
    assert!(events.contains(&ClientEvent::HandshakeFailed));
    assert!(events.contains(&ClientEvent::AuthExpired));

    // Second handshake failure in the same (host, token) epoch does not double-fire.
    http.push_ok(json_response(
        200,
        &json!({ "authRequired": true, "authenticated": false }),
    ));
    clock.advance_ms(1_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(unauthorized_calls.load(Ordering::SeqCst), 1);
    assert!(!client.drain_events().contains(&ClientEvent::AuthExpired));

    // Third handshake starts a pending probe; rotating token before it completes suppresses it.
    let stale_probe = http.push_pending_response();
    clock.advance_ms(2_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(stale_probe.request().is_some());

    client.set_token(Some(token("fresh_tok")));
    stale_probe.respond(Ok(json_response(
        200,
        &json!({ "authRequired": true, "authenticated": false }),
    )));
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(unauthorized_calls.load(Ordering::SeqCst), 1);
    assert!(!client.drain_events().contains(&ClientEvent::AuthExpired));
}

#[test]
fn handshake_failed_skips_auth_probe_when_target_changed_mid_handshake() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let pending = ws.push_connect_pending();

    let (client, driver) = PieClient::builder(http.clone(), ws, clock)
        .host(host())
        .token(token("old_tok"))
        .build();
    let mut run = Box::pin(driver.run());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());

    client.set_token(Some(token("new_tok")));
    pending.resolve_err(ClientError::with_message(ErrorKind::Transport, "401"));
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(http.requests().is_empty());
    assert!(!client.drain_events().contains(&ClientEvent::AuthExpired));
}

#[test]
fn open_socket_without_host_closes_cleanly_without_handshake_failed() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let _sock = ws.push_connect_ok();

    let (client, driver) = PieClient::new(http, ws.clone(), clock);
    let mut run = Box::pin(driver.run());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Closed);
    assert!(ws.connect_requests().is_empty());
    assert!(
        !client
            .drain_events()
            .contains(&ClientEvent::HandshakeFailed)
    );

    client.set_host(Some(host()));
    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Open);
    assert_eq!(ws.connect_requests().len(), 1);
}

#[test]
fn close_and_driver_drop_fail_pending_requests_update_snapshot_and_end_events() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let _sock = ws.push_connect_ok();

    let (client, driver) = PieClient::builder(http, ws, clock).host(host()).build();
    let mut run = Box::pin(driver.run());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    let _ = client.drain_events();

    let mut req_fut = Box::pin(client.create_session("/repo"));
    assert!(poll_once(req_fut.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());

    let mut ev_fut = Box::pin(client.next_event());
    assert!(poll_once(ev_fut.as_mut()).is_pending());

    client.close();
    assert!(poll_once(run.as_mut()).is_ready());
    assert_eq!(client.connection(), ConnectionState::Closed);
    assert!(matches!(
        poll_once(req_fut.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::Closed
    ));
    assert_eq!(poll_once(ev_fut.as_mut()), Poll::Ready(None));

    let mut after_close = Box::pin(client.create_session("/repo"));
    assert!(matches!(
        poll_once(after_close.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::Closed
    ));

    let (client2, driver2) = PieClient::new(
        FakeHttpTransport::new(),
        FakeWsTransport::new(),
        FakeClock::default(),
    );
    drop(driver2);
    let mut ev2 = Box::pin(client2.next_event());
    assert_eq!(poll_once(ev2.as_mut()), Poll::Ready(None));
}

#[test]
fn dropping_last_client_handle_stops_driver() {
    let (client, driver) = PieClient::new(
        FakeHttpTransport::new(),
        FakeWsTransport::new(),
        FakeClock::default(),
    );
    let (hits, waker) = counting_waker();
    let mut run = Box::pin(driver.run());
    assert!(poll_with(run.as_mut(), &waker).is_pending());

    let clone = client.clone();
    drop(clone);
    assert_eq!(hits.0.load(Ordering::SeqCst), 0);
    assert!(poll_with(run.as_mut(), &waker).is_pending());

    drop(client);
    assert_eq!(hits.0.load(Ordering::SeqCst), 1);
    assert!(poll_with(run.as_mut(), &waker).is_ready());
}

#[test]
fn from_http_client_shares_target_and_unauthorized_epoch() {
    let http_transport = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&calls);

    let http = HttpClient::builder(http_transport.clone())
        .host(host())
        .token(token("shared_tok"))
        .on_unauthorized(move || {
            calls_ref.fetch_add(1, Ordering::SeqCst);
        })
        .build();
    let (client, driver) =
        PieClient::from_http_client(http.clone(), ws.clone(), clock, WsConfig::default());
    let mut run = Box::pin(driver.run());

    assert_eq!(client.host(), Some(host()));
    http.set_token(Some(token("rotated_tok")));
    assert_eq!(
        client.token().as_ref().map(AuthToken::expose_secret),
        Some("rotated_tok")
    );

    // 401 on HttpClient consumes this epoch's unauthorized hook.
    http_transport.push_ok(json_response(401, &json!({ "error": "Unauthorized" })));
    let mut dir_fut = Box::pin(client.http().list_directories(None));
    assert!(matches!(poll_once(dir_fut.as_mut()), Poll::Ready(Err(_))));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // Subsequent WS handshake failure in the same epoch does not double-fire on_unauthorized.
    ws.push_connect_error(ClientError::with_message(ErrorKind::Transport, "401"));
    http_transport.push_ok(json_response(
        200,
        &json!({ "authRequired": true, "authenticated": false }),
    ));
    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn next_event_wakes_multiple_waiters_and_emits_auth_expired_without_hook() {
    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    ws.push_connect_error(ClientError::with_message(ErrorKind::Transport, "401"));
    http.push_ok(json_response(
        200,
        &json!({ "authRequired": true, "authenticated": false }),
    ));

    let (client, driver) = PieClient::builder(http, ws, clock)
        .host(host())
        .token(token("expired_no_hook"))
        .build();
    let mut run = Box::pin(driver.run());

    let (hits_a, waker_a) = counting_waker();
    let (hits_b, waker_b) = counting_waker();
    let mut ev1 = Box::pin(client.next_event());
    let mut ev2 = Box::pin(client.next_event());
    assert!(poll_with(ev1.as_mut(), &waker_a).is_pending());
    assert!(poll_with(ev2.as_mut(), &waker_b).is_pending());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(hits_a.0.load(Ordering::SeqCst) >= 1);
    assert!(hits_b.0.load(Ordering::SeqCst) >= 1);

    let mut collected = Vec::new();
    while let Poll::Ready(Some(ev)) = poll_once(ev1.as_mut()) {
        collected.push(ev);
        ev1 = Box::pin(client.next_event());
    }
    assert!(collected.contains(&ClientEvent::AuthExpired));
}

#[test]
fn sink_send_failure_drops_socket_and_reconnects() {
    struct FailingSendWs(AtomicUsize);
    struct FailingSink;
    struct IdleStream;

    impl WsSink for FailingSink {
        fn send(&mut self, _text: String) -> BoxFuture<'_, Result<(), ClientError>> {
            Box::pin(async {
                Err(ClientError::with_message(
                    ErrorKind::Transport,
                    "broken pipe",
                ))
            })
        }
        fn close(&mut self, _code: u16, _reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
            Box::pin(async { Ok(()) })
        }
    }
    impl WsStream for IdleStream {
        fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
            Box::pin(std::future::pending())
        }
    }
    impl WsTransport for FailingSendWs {
        type Sink = FailingSink;
        type Stream = IdleStream;
        fn connect(&self, _req: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {
                Ok(WsConnection {
                    sink: FailingSink,
                    stream: IdleStream,
                })
            })
        }
    }

    let ws = Arc::new(FailingSendWs(AtomicUsize::new(0)));
    let clock = FakeClock::default();
    let (client, driver) =
        PieClient::builder(FakeHttpTransport::new(), Arc::clone(&ws), clock.clone())
            .host(host())
            .build();
    let mut run = Box::pin(driver.run());

    client.connect();
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Open);

    let mut req = Box::pin(client.create_session("/repo"));
    assert!(poll_once(req.as_mut()).is_pending());
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(client.connection(), ConnectionState::Reconnecting);
    assert!(matches!(
        poll_once(req.as_mut()),
        Poll::Ready(Err(ref err)) if *err.kind() == ErrorKind::Disconnected
    ));

    clock.advance_ms(1_000);
    assert!(poll_once(run.as_mut()).is_pending());
    assert_eq!(ws.0.load(Ordering::SeqCst), 2);
}

#[test]
fn debug_redacts_secrets() {
    let builder = PieClient::builder(
        FakeHttpTransport::new(),
        FakeWsTransport::new(),
        FakeClock::default(),
    )
    .host(host())
    .token(token("super_secret_token_999"));
    assert!(!format!("{builder:?}").contains("super_secret_token_999"));

    let (client, driver) = builder.build();
    assert!(!format!("{client:?}").contains("super_secret_token_999"));
    assert!(!format!("{driver:?}").contains("super_secret_token_999"));
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn native_types_and_futures_are_send_and_sync() {
    use pie_client::{PieClientBuilder, PieDriver};

    fn assert_send_sync<T: Send + Sync>() {}
    fn assert_send<T: Send>(_: &T) {}

    assert_send_sync::<PieClient<FakeHttpTransport>>();
    assert_send_sync::<PieClientBuilder<FakeHttpTransport, FakeWsTransport, FakeClock>>();
    assert_send_sync::<PieDriver<FakeHttpTransport, FakeWsTransport, FakeClock>>();

    let (client, driver) = PieClient::new(
        FakeHttpTransport::new(),
        FakeWsTransport::new(),
        FakeClock::default(),
    );
    let run_fut = driver.run();
    assert_send(&run_fut);
    let ev_fut = client.next_event();
    assert_send(&ev_fut);
    let create_fut = client.create_session("/repo");
    assert_send(&create_fut);
    let cmd_fut = client.send_session_command(sid("s1"), SessionCommand::Abort {});
    assert_send(&cmd_fut);
    let ui_fut = client.send_session_ui_response(
        sid("s1"),
        SessionUiResponse::Cancelled {
            id: "dlg-1".to_owned(),
        },
    );
    assert_send(&ui_fut);
}

#[cfg(target_arch = "wasm32")]
mod wasm_stubs {
    use std::cell::RefCell;
    use std::rc::Rc;

    use pie_client::http::{HttpRequest, HttpResponse};
    use pie_client::transport::{
        BoxFuture, Clock, HttpTransport, WsConnectFuture, WsConnectRequest, WsEvent, WsSink,
        WsStream, WsTransport,
    };
    use pie_client::{ClientError, CoreClock, EpochMs, ErrorKind, MonotonicMs};

    pub struct LocalHttp(pub Rc<RefCell<usize>>);
    impl HttpTransport for LocalHttp {
        fn send(&self, _request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
            *self.0.borrow_mut() += 1;
            Box::pin(async { Err(ClientError::new(ErrorKind::Transport)) })
        }
    }

    pub struct LocalWs(pub Rc<RefCell<usize>>);
    pub struct LocalSink;
    pub struct LocalStream;
    impl WsSink for LocalSink {
        fn send(&mut self, _text: String) -> BoxFuture<'_, Result<(), ClientError>> {
            Box::pin(async { Ok(()) })
        }
        fn close(&mut self, _code: u16, _reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
            Box::pin(async { Ok(()) })
        }
    }
    impl WsStream for LocalStream {
        fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
            Box::pin(async { WsEvent::Closed(None) })
        }
    }
    impl WsTransport for LocalWs {
        type Sink = LocalSink;
        type Stream = LocalStream;
        fn connect(
            &self,
            _request: WsConnectRequest,
        ) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
            *self.0.borrow_mut() += 1;
            Box::pin(async { Err(ClientError::new(ErrorKind::Transport)) })
        }
    }

    pub struct LocalClock(pub Rc<RefCell<u64>>);
    impl Clock for LocalClock {
        fn now(&self) -> CoreClock {
            let ms = *self.0.borrow();
            CoreClock {
                monotonic_ms: MonotonicMs(ms),
                epoch_ms: EpochMs(i64::try_from(ms).unwrap_or(0)),
            }
        }
        fn sleep_until(&self, _deadline: MonotonicMs) -> BoxFuture<'_, ()> {
            Box::pin(async {})
        }
    }
}

#[cfg(target_arch = "wasm32")]
#[test]
fn wasm_supports_non_send_transports_and_hooks() {
    use std::cell::RefCell;
    use std::rc::Rc;

    let hook_hits = Rc::new(RefCell::new(0_usize));
    let hook_ref = Rc::clone(&hook_hits);
    let (client, driver) = PieClient::builder(
        wasm_stubs::LocalHttp(Rc::new(RefCell::new(0))),
        wasm_stubs::LocalWs(Rc::new(RefCell::new(0))),
        wasm_stubs::LocalClock(Rc::new(RefCell::new(0))),
    )
    .on_unauthorized(move || {
        *hook_ref.borrow_mut() += 1;
    })
    .build();
    client.close();
    let mut run = Box::pin(driver.run());
    assert!(poll_once(run.as_mut()).is_ready());
}
