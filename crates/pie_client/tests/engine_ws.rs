use std::num::NonZeroU64;

use pie_client::engine::ws::{
    ConnectionState, HEARTBEAT_FRAME, WsConfig, WsEffect, WsInput, WsRequest, WsStateMachine,
};
use pie_client::{ClientError, ErrorKind, MonotonicMs};
use pie_protocol::ids::{SessionId, WsRequestId};
use pie_protocol::ws::{WsClientMessage, WsErrorCode, WsServerMessage};

const fn nz(value: u64) -> NonZeroU64 {
    NonZeroU64::new(value).expect("non-zero test duration")
}

/// Durations of the TS tests: a 100 ms heartbeat, 250 ms silence, 50..200 ms backoff, 200 ms requests.
const TEST_CONFIG: WsConfig = WsConfig {
    heartbeat_interval_ms: nz(100),
    heartbeat_timeout_ms: nz(250),
    reconnect_base_delay_ms: nz(50),
    reconnect_max_delay_ms: nz(200),
    request_timeout_ms: nz(200),
};

const fn ms(value: u64) -> MonotonicMs {
    MonotonicMs(value)
}

fn detach(session_id: &str) -> WsRequest {
    WsRequest::Detach {
        session_id: SessionId::parse(session_id).expect("session id"),
    }
}

fn detached_reply(request_id: &str) -> WsEffect {
    WsEffect::Response {
        request_id: WsRequestId::parse(request_id).expect("request id"),
        result: Ok(Box::new(WsServerMessage::SessionDetached {
            request_id: WsRequestId::parse(request_id).expect("request id"),
            session_id: SessionId::parse("s1").expect("session id"),
        })),
    }
}

fn error_reply(request_id: &str, code: WsErrorCode, message: &str) -> WsEffect {
    WsEffect::Response {
        request_id: WsRequestId::parse(request_id).expect("request id"),
        result: Err(ClientError::with_message(
            ErrorKind::WsError { code },
            message,
        )),
    }
}

fn timed_out(request_id: &str) -> WsEffect {
    WsEffect::Response {
        request_id: WsRequestId::parse(request_id).expect("request id"),
        result: Err(ClientError::new(ErrorKind::Timeout)),
    }
}

fn given_up(request_id: &str, kind: ErrorKind, message: &str) -> WsEffect {
    WsEffect::Response {
        request_id: WsRequestId::parse(request_id).expect("request id"),
        result: Err(ClientError::with_message(kind, message)),
    }
}

fn connect(generation: u64) -> WsEffect {
    WsEffect::Connect { generation }
}

fn close(generation: u64, code: u16, reason: &'static str) -> WsEffect {
    WsEffect::Close {
        generation,
        code,
        reason,
    }
}

fn send(text: &str) -> WsEffect {
    WsEffect::Send(text.to_owned())
}

fn state(state: ConnectionState) -> WsEffect {
    WsEffect::State(state)
}

fn handshake_failed(generation: u64) -> WsEffect {
    WsEffect::HandshakeFailed { generation }
}

fn opened(generation: u64) -> WsInput {
    WsInput::Opened { generation }
}

fn socket_closed(generation: u64) -> WsInput {
    WsInput::Closed { generation }
}

fn frame(generation: u64, text: &str) -> WsInput {
    WsInput::Frame {
        generation,
        text: text.to_owned(),
    }
}

#[test]
fn heartbeats_then_silence_timeout_reconnects_with_backoff() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);

    assert_eq!(
        machine.step(WsInput::Connect, ms(0)),
        [state(ConnectionState::Connecting), connect(0)]
    );
    assert_eq!(
        machine.step(opened(0), ms(0)),
        [state(ConnectionState::Open)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(ms(100)));

    assert_eq!(
        machine.step(WsInput::Tick, ms(100)),
        [send(HEARTBEAT_FRAME)]
    );

    // Any inbound frame pushes the silence deadline out.
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), ms(140)), []);
    assert_eq!(machine.next_deadline_ms(), Some(ms(200)));
    machine.step(WsInput::Tick, ms(290));
    assert_eq!(machine.state(), ConnectionState::Open);

    assert_eq!(machine.next_deadline_ms(), Some(ms(390)));
    assert_eq!(
        machine.step(WsInput::Tick, ms(390)),
        [
            close(0, 4000, "Heartbeat timeout"),
            state(ConnectionState::Reconnecting),
        ]
    );
    assert_eq!(machine.next_deadline_ms(), Some(ms(440)));
    assert_eq!(machine.step(WsInput::Tick, ms(439)), []);

    assert_eq!(
        machine.step(WsInput::Tick, ms(440)),
        [state(ConnectionState::Connecting), connect(1)]
    );
    // A socket that fails before opening doubles the next delay and reports the handshake.
    assert_eq!(
        machine.step(socket_closed(1), ms(440)),
        [state(ConnectionState::Reconnecting), handshake_failed(1)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(ms(540)));
    assert_eq!(machine.step(WsInput::Tick, ms(539)), []);
    assert_eq!(
        machine.step(WsInput::Tick, ms(540)),
        [state(ConnectionState::Connecting), connect(2)]
    );

    // Opening resets the backoff.
    assert_eq!(
        machine.step(opened(2), ms(540)),
        [state(ConnectionState::Open)]
    );
    assert_eq!(
        machine.step(socket_closed(2), ms(540)),
        [state(ConnectionState::Reconnecting)]
    );
    assert_eq!(
        machine.step(WsInput::Tick, ms(590)),
        [state(ConnectionState::Connecting), connect(3)]
    );

    assert_eq!(
        machine.step(WsInput::Disconnect, ms(590)),
        [
            close(3, 1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
    assert_eq!(machine.next_deadline_ms(), None);
}

#[test]
fn silence_timeout_drops_a_half_open_socket_without_its_close() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);

    machine.step(WsInput::Connect, ms(0));
    machine.step(opened(0), ms(0));
    assert_eq!(
        machine.step(WsInput::Tick, ms(250)),
        [
            close(0, 4000, "Heartbeat timeout"),
            state(ConnectionState::Reconnecting),
        ]
    );
    assert_eq!(
        machine.step(WsInput::Tick, ms(300)),
        [state(ConnectionState::Connecting), connect(1)]
    );

    // The close of the abandoned socket arrives late and counts as stale.
    assert_eq!(machine.step(socket_closed(0), ms(300)), []);
    assert_eq!(machine.state(), ConnectionState::Connecting);
    assert_eq!(
        machine.step(WsInput::Disconnect, ms(300)),
        [
            close(1, 1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
}

#[test]
fn handshake_failure_reports_and_a_new_connect_opens_right_away() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);

    assert_eq!(
        machine.step(WsInput::Connect, ms(0)),
        [state(ConnectionState::Connecting), connect(0)]
    );
    assert_eq!(
        machine.step(socket_closed(0), ms(1)),
        [state(ConnectionState::Reconnecting), handshake_failed(0)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(ms(51)));

    assert_eq!(
        machine.step(WsInput::Connect, ms(2)),
        [state(ConnectionState::Connecting), connect(1)]
    );
    assert_eq!(machine.next_deadline_ms(), None);
    assert_eq!(
        machine.step(opened(1), ms(3)),
        [state(ConnectionState::Open)]
    );

    // Frames of a stale socket do not touch the open one.
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), ms(100)), []);
    assert_eq!(machine.step(frame(1, "null"), ms(100)), []);
    assert_eq!(machine.next_deadline_ms(), Some(ms(103)));
    assert_eq!(
        machine.step(WsInput::Disconnect, ms(100)),
        [
            close(1, 1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
}

#[test]
fn connect_while_open_is_a_no_op_and_backoff_is_capped() {
    let mut machine = WsStateMachine::default();

    assert_eq!(
        machine.step(WsInput::Connect, ms(0)),
        [state(ConnectionState::Connecting), connect(0)]
    );
    machine.step(opened(0), ms(0));
    assert_eq!(machine.step(WsInput::Connect, ms(10)), []);
    assert_eq!(machine.state(), ConnectionState::Open);

    let mut now = ms(10);
    let mut delays = Vec::new();
    for generation in 0..8 {
        machine.step(socket_closed(generation), now);
        let reconnect_at = machine.next_deadline_ms().expect("a reconnect is pending");
        delays.push(reconnect_at.0 - now.0);
        now = reconnect_at;
        assert_eq!(
            machine.step(WsInput::Tick, now),
            [state(ConnectionState::Connecting), connect(generation + 1)]
        );
    }
    assert_eq!(delays, [500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);

    assert_eq!(
        machine.step(WsInput::Disconnect, now),
        [
            close(8, 1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
    assert_eq!(machine.step(WsInput::Disconnect, now.saturating_add(1)), []);
}

#[test]
fn duplicate_opened_and_frames_before_opened_are_ignored() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);
    machine.step(WsInput::Connect, ms(0));

    // A frame delivered before `Opened` is dropped rather than routed as a push.
    assert_eq!(
        machine.step(frame(0, r#"{"type":"catalog:remove","id":"s1"}"#), ms(1)),
        []
    );
    assert_eq!(
        machine.step(opened(0), ms(10)),
        [state(ConnectionState::Open)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(ms(110)));

    // A duplicate `Opened` on the same generation does not reset heartbeat timers.
    assert_eq!(machine.step(opened(0), ms(90)), []);
    assert_eq!(machine.next_deadline_ms(), Some(ms(110)));
}

#[test]
fn timers_saturate_near_u64_max() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);
    machine.step(WsInput::Connect, ms(u64::MAX - 5));
    machine.step(opened(0), ms(u64::MAX - 5));
    assert_eq!(machine.next_deadline_ms(), Some(ms(u64::MAX)));
    let queued = machine
        .request(detach("s1"), ms(u64::MAX - 5))
        .expect("open");
    assert_eq!(queued.request_id.as_str(), "req-1");
}

fn open_machine() -> WsStateMachine {
    let mut machine = WsStateMachine::new(TEST_CONFIG);
    machine.step(WsInput::Connect, ms(0));
    machine.step(opened(0), ms(0));
    machine
}

#[test]
fn requests_need_an_open_socket_and_get_monotonic_ids() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);
    let closed = machine
        .request(detach("s1"), ms(0))
        .expect_err("no socket yet");
    assert_eq!(closed.kind(), &ErrorKind::NotConnected);
    assert_eq!(closed.to_string(), "WebSocket is not connected.");

    machine.step(WsInput::Connect, ms(0));
    assert_eq!(
        machine
            .request(detach("s1"), ms(0))
            .expect_err("still connecting")
            .kind(),
        &ErrorKind::NotConnected
    );
    machine.step(opened(0), ms(0));

    let queued = machine.request(detach("s1"), ms(10)).expect("open");
    assert_eq!(
        queued.frame,
        r#"{"type":"session:detach","requestId":"req-1","sessionId":"s1"}"#
    );
    assert_eq!(queued.request_id.as_str(), "req-1");
    assert_eq!(machine.next_deadline_ms(), Some(ms(100)));

    // A reconnect does not reset the sequence.
    machine.step(socket_closed(0), ms(20));
    machine.step(WsInput::Tick, ms(70));
    machine.step(opened(1), ms(70));
    let queued = machine.request(detach("s1"), ms(80)).expect("open again");
    assert_eq!(queued.request_id.as_str(), "req-2");
    assert_eq!(machine.next_deadline_ms(), Some(ms(170)));
}

#[test]
fn replies_errors_and_pushes_route_by_request_id() {
    let mut machine = open_machine();
    machine.request(detach("s1"), ms(0)).expect("open");
    machine.request(detach("s1"), ms(1)).expect("open");

    // A reply for a pending request resolves it; the same reply for an unknown id is dropped.
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"session:detached","requestId":"req-1","sessionId":"s1"}"#
            ),
            ms(2)
        ),
        [detached_reply("req-1")]
    );
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"session:detached","requestId":"req-1","sessionId":"s1"}"#
            ),
            ms(3)
        ),
        []
    );

    // A `ws:error` that names a pending request rejects it with the server's message.
    assert_eq!(
        machine.step(
            frame(0, r#"{"type":"ws:error","code":"not_found","message":"no such session","requestId":"req-2"}"#),
            ms(4)
        ),
        [error_reply("req-2", WsErrorCode::NotFound, "no such session")]
    );
    // A `ws:error` for an unknown or already-answered request id is dropped.
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"ws:error","code":"not_found","message":"late","requestId":"req-2"}"#
            ),
            ms(4)
        ),
        []
    );
    // A `ws:error` without a request id is a push.
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"ws:error","code":"internal_error","message":"boom"}"#
            ),
            ms(5)
        ),
        [WsEffect::Push(Box::new(WsServerMessage::Error {
            code: WsErrorCode::InternalError,
            message: "boom".to_owned(),
            request_id: None,
        }))]
    );

    // Catalog and session frames are pushes; heartbeats are silence only.
    assert_eq!(
        machine.step(frame(0, r#"{"type":"catalog:remove","id":"s1"}"#), ms(6)),
        [WsEffect::Push(Box::new(WsServerMessage::CatalogRemove {
            id: SessionId::parse("s1").expect("session id"),
        }))]
    );
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), ms(7)), []);

    // Without the silence reset the deadline would be the 250 ms silence timeout; the frame at
    // 240 ms moved it past the 200 ms heartbeat.
    assert_eq!(
        machine.step(WsInput::Tick, ms(100)),
        [send(HEARTBEAT_FRAME)]
    );
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), ms(240)), []);
    assert_eq!(machine.next_deadline_ms(), Some(ms(200)));
}

#[test]
fn silent_time_and_lost_sockets_answer_pending_requests_with_the_cause() {
    let mut machine = open_machine();
    machine.request(detach("s1"), ms(0)).expect("open");
    assert_eq!(
        machine.step(WsInput::Tick, ms(100)),
        [send(HEARTBEAT_FRAME)]
    );
    assert_eq!(
        machine.step(WsInput::Tick, ms(200)),
        [timed_out("req-1"), send(HEARTBEAT_FRAME)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(ms(250)));

    machine.request(detach("s1"), ms(200)).expect("open");
    assert_eq!(
        machine.step(WsInput::Tick, ms(250)),
        [
            close(0, 4000, "Heartbeat timeout"),
            given_up(
                "req-2",
                ErrorKind::Disconnected,
                "WebSocket heartbeat timed out."
            ),
            state(ConnectionState::Reconnecting),
        ]
    );
    machine.step(WsInput::Tick, ms(300));
    machine.step(opened(1), ms(300));
    machine.request(detach("s1"), ms(300)).expect("open");
    assert_eq!(
        machine.step(socket_closed(1), ms(400)),
        [
            given_up(
                "req-3",
                ErrorKind::Disconnected,
                "WebSocket connection closed."
            ),
            state(ConnectionState::Reconnecting),
        ]
    );
    machine.step(WsInput::Tick, ms(500));
    machine.step(opened(2), ms(500));
    machine.request(detach("s1"), ms(500)).expect("open");
    assert_eq!(
        machine.step(WsInput::Disconnect, ms(600)),
        [
            close(2, 1000, "Client disconnected"),
            given_up("req-4", ErrorKind::Closed, "The client disconnected."),
            state(ConnectionState::Closed),
        ]
    );
}

#[test]
fn frames_outside_the_protocol_are_dropped_without_effects() {
    let mut machine = open_machine();
    for text in [
        "null",
        "123",
        "{",
        r#"{"type":"session:detached"}"#,
        r#"{"type":"catalog:remove","id":"s1","extra":1}"#,
    ] {
        assert_eq!(machine.step(frame(0, text), ms(1)), [], "{text}");
    }
    // A non-string frame never reaches the machine, so nothing else can be dropped.
    assert_eq!(machine.state(), ConnectionState::Open);
}

#[test]
fn every_request_kind_serializes_as_its_protocol_message() {
    let command: WsClientMessage = serde_json::from_str(
        r#"{"command":{"message":"hello","type":"prompt"},"requestId":"x","sessionId":"s1","type":"session:command"}"#,
    )
    .expect("parses");
    let WsClientMessage::SessionCommand { command, .. } = command else {
        panic!("a command");
    };
    let ui: WsClientMessage = serde_json::from_str(
        r#"{"requestId":"x","response":{"confirmed":true,"id":"d1","type":"extension_ui_response"},"sessionId":"s1","type":"session:ui-response"}"#,
    )
    .expect("parses");
    let WsClientMessage::SessionUiResponse { response, .. } = ui else {
        panic!("a ui response");
    };
    let session_id = SessionId::parse("s1").expect("session id");

    let requests = [
        (
            WsRequest::Create {
                cwd: "/home/user".to_owned(),
            },
            serde_json::json!({"type": "session:create", "requestId": "req-1", "cwd": "/home/user"}),
        ),
        (
            WsRequest::Command {
                command,
                session_id: session_id.clone(),
            },
            serde_json::json!({"type": "session:command", "requestId": "req-2", "sessionId": "s1", "command": {"type": "prompt", "message": "hello"}}),
        ),
        (
            WsRequest::Attach {
                entries_version: None,
                session_id: session_id.clone(),
                since: Some(pie_protocol::ids::SessionEntryId::parse("e1").expect("entry id")),
            },
            serde_json::json!({"type": "session:attach", "requestId": "req-3", "sessionId": "s1", "since": "e1"}),
        ),
        (
            WsRequest::UiResponse {
                response,
                session_id: session_id.clone(),
            },
            serde_json::json!({"type": "session:ui-response", "requestId": "req-4", "sessionId": "s1", "response": {"type": "extension_ui_response", "id": "d1", "confirmed": true}}),
        ),
        (
            WsRequest::Detach { session_id },
            serde_json::json!({"type": "session:detach", "requestId": "req-5", "sessionId": "s1"}),
        ),
    ];

    let mut machine = open_machine();
    for (request, expected) in requests {
        let queued = machine.request(request, ms(0)).expect("open");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&queued.frame).expect("json"),
            expected
        );
    }
    assert_eq!(machine.next_deadline_ms(), Some(ms(100)));
}
