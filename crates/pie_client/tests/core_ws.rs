use pie_client::core::ws::{
    ConnectionState, HEARTBEAT_FRAME, WsConfig, WsEffect, WsInput, WsRequest, WsStateMachine,
};
use pie_client::{ClientError, ErrorKind};
use pie_protocol::ids::{SessionId, WsRequestId};
use pie_protocol::ws::{WsClientMessage, WsErrorCode, WsServerMessage};

/// Durations of the TS tests: a 100 ms heartbeat, 250 ms silence, 50..200 ms backoff, 200 ms requests.
const TEST_CONFIG: WsConfig = WsConfig {
    heartbeat_interval_ms: 100,
    heartbeat_timeout_ms: 250,
    reconnect_base_delay_ms: 50,
    reconnect_max_delay_ms: 200,
    request_timeout_ms: 200,
};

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

fn close(code: u16, reason: &'static str) -> WsEffect {
    WsEffect::Close { code, reason }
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
        machine.step(WsInput::Connect, 0),
        [state(ConnectionState::Connecting), connect(0)]
    );
    assert_eq!(machine.step(opened(0), 0), [state(ConnectionState::Open)]);
    assert_eq!(machine.next_deadline_ms(), Some(100));

    assert_eq!(machine.step(WsInput::Tick, 100), [send(HEARTBEAT_FRAME)]);

    // Any inbound frame pushes the silence deadline out.
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), 140), []);
    assert_eq!(machine.next_deadline_ms(), Some(200));
    machine.step(WsInput::Tick, 290);
    assert_eq!(machine.state(), ConnectionState::Open);

    assert_eq!(machine.next_deadline_ms(), Some(390));
    assert_eq!(
        machine.step(WsInput::Tick, 390),
        [
            close(1001, "Heartbeat timeout"),
            state(ConnectionState::Reconnecting),
        ]
    );
    assert_eq!(machine.next_deadline_ms(), Some(440));
    assert_eq!(machine.step(WsInput::Tick, 439), []);

    assert_eq!(
        machine.step(WsInput::Tick, 440),
        [state(ConnectionState::Connecting), connect(1)]
    );
    // A socket that fails before opening doubles the next delay and reports the handshake.
    assert_eq!(
        machine.step(socket_closed(1), 440),
        [state(ConnectionState::Reconnecting), handshake_failed(1)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(540));
    assert_eq!(machine.step(WsInput::Tick, 539), []);
    assert_eq!(
        machine.step(WsInput::Tick, 540),
        [state(ConnectionState::Connecting), connect(2)]
    );

    // Opening resets the backoff.
    assert_eq!(machine.step(opened(2), 540), [state(ConnectionState::Open)]);
    assert_eq!(
        machine.step(socket_closed(2), 540),
        [state(ConnectionState::Reconnecting)]
    );
    assert_eq!(
        machine.step(WsInput::Tick, 590),
        [state(ConnectionState::Connecting), connect(3)]
    );

    assert_eq!(
        machine.step(WsInput::Disconnect, 590),
        [
            close(1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
    assert_eq!(machine.next_deadline_ms(), None);
}

#[test]
fn silence_timeout_drops_a_half_open_socket_without_its_close() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);

    machine.step(WsInput::Connect, 0);
    machine.step(opened(0), 0);
    assert_eq!(
        machine.step(WsInput::Tick, 250),
        [
            close(1001, "Heartbeat timeout"),
            state(ConnectionState::Reconnecting),
        ]
    );
    assert_eq!(
        machine.step(WsInput::Tick, 300),
        [state(ConnectionState::Connecting), connect(1)]
    );

    // The close of the abandoned socket arrives late and counts as stale.
    assert_eq!(machine.step(socket_closed(0), 300), []);
    assert_eq!(machine.state(), ConnectionState::Connecting);
    assert_eq!(
        machine.step(WsInput::Disconnect, 300),
        [
            close(1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
}

#[test]
fn handshake_failure_reports_and_a_new_connect_opens_right_away() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);

    assert_eq!(
        machine.step(WsInput::Connect, 0),
        [state(ConnectionState::Connecting), connect(0)]
    );
    assert_eq!(
        machine.step(socket_closed(0), 1),
        [state(ConnectionState::Reconnecting), handshake_failed(0)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(51));

    assert_eq!(
        machine.step(WsInput::Connect, 2),
        [state(ConnectionState::Connecting), connect(1)]
    );
    assert_eq!(machine.next_deadline_ms(), None);
    assert_eq!(machine.step(opened(1), 3), [state(ConnectionState::Open)]);

    // Frames of a stale socket do not touch the open one.
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), 100), []);
    assert_eq!(machine.step(frame(1, "null"), 100), []);
    assert_eq!(machine.next_deadline_ms(), Some(103));
    assert_eq!(
        machine.step(WsInput::Disconnect, 100),
        [
            close(1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
}

#[test]
fn connect_while_open_is_a_no_op_and_backoff_is_capped() {
    let mut machine = WsStateMachine::new(WsConfig::default());

    assert_eq!(
        machine.step(WsInput::Connect, 0),
        [state(ConnectionState::Connecting), connect(0)]
    );
    machine.step(opened(0), 0);
    assert_eq!(machine.step(WsInput::Connect, 10), []);
    assert_eq!(machine.state(), ConnectionState::Open);

    let mut now_ms = 10;
    let mut delays = Vec::new();
    for generation in 0..8 {
        machine.step(socket_closed(generation), now_ms);
        let reconnect_at_ms = machine.next_deadline_ms().expect("a reconnect is pending");
        delays.push(reconnect_at_ms - now_ms);
        now_ms = reconnect_at_ms;
        assert_eq!(
            machine.step(WsInput::Tick, now_ms),
            [state(ConnectionState::Connecting), connect(generation + 1)]
        );
    }
    assert_eq!(delays, [500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);

    assert_eq!(
        machine.step(WsInput::Disconnect, now_ms),
        [
            close(1000, "Client disconnected"),
            state(ConnectionState::Closed)
        ]
    );
    assert_eq!(machine.step(WsInput::Disconnect, now_ms + 1), []);
}

fn open_machine() -> WsStateMachine {
    let mut machine = WsStateMachine::new(TEST_CONFIG);
    machine.step(WsInput::Connect, 0);
    machine.step(opened(0), 0);
    machine
}

#[test]
fn requests_need_an_open_socket_and_get_monotonic_ids() {
    let mut machine = WsStateMachine::new(TEST_CONFIG);
    let closed = machine.request(detach("s1"), 0).expect_err("no socket yet");
    assert_eq!(closed.kind, ErrorKind::NotConnected);
    assert_eq!(closed.to_string(), "WebSocket is not connected.");

    machine.step(WsInput::Connect, 0);
    assert_eq!(
        machine
            .request(detach("s1"), 0)
            .expect_err("still connecting")
            .kind,
        ErrorKind::NotConnected
    );
    machine.step(opened(0), 0);

    let queued = machine.request(detach("s1"), 10).expect("open");
    assert_eq!(
        queued.frame,
        r#"{"type":"session:detach","requestId":"req-1","sessionId":"s1"}"#
    );
    assert_eq!(queued.request_id.as_str(), "req-1");
    assert_eq!(machine.next_deadline_ms(), Some(100));

    // A reconnect does not reset the sequence.
    machine.step(socket_closed(0), 20);
    machine.step(WsInput::Tick, 70);
    machine.step(opened(1), 70);
    let queued = machine.request(detach("s1"), 80).expect("open again");
    assert_eq!(queued.request_id.as_str(), "req-2");
    assert_eq!(machine.next_deadline_ms(), Some(170));
}

#[test]
fn replies_errors_and_pushes_route_by_request_id() {
    let mut machine = open_machine();
    machine.request(detach("s1"), 0).expect("open");
    machine.request(detach("s1"), 1).expect("open");

    // A reply for a pending request resolves it; the same reply for an unknown id is dropped.
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"session:detached","requestId":"req-1","sessionId":"s1"}"#
            ),
            2
        ),
        [detached_reply("req-1")]
    );
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"session:detached","requestId":"req-1","sessionId":"s1"}"#
            ),
            3
        ),
        []
    );

    // A `ws:error` that names a pending request rejects it with the server's message.
    assert_eq!(
        machine.step(
            frame(0, r#"{"type":"ws:error","code":"not_found","message":"no such session","requestId":"req-2"}"#),
            4
        ),
        [error_reply("req-2", WsErrorCode::NotFound, "no such session")]
    );
    // A `ws:error` that names no request, or an unknown one, is a push.
    assert_eq!(
        machine.step(
            frame(
                0,
                r#"{"type":"ws:error","code":"internal_error","message":"boom"}"#
            ),
            5
        ),
        [WsEffect::Push(Box::new(WsServerMessage::Error {
            code: WsErrorCode::InternalError,
            message: "boom".to_owned(),
            request_id: None,
        }))]
    );

    // Catalog and session frames are pushes; heartbeats are silence only.
    assert_eq!(
        machine.step(frame(0, r#"{"type":"catalog:remove","id":"s1"}"#), 6),
        [WsEffect::Push(Box::new(WsServerMessage::CatalogRemove {
            id: SessionId::parse("s1").expect("session id"),
        }))]
    );
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), 7), []);

    // Without the silence reset the deadline would be the 250 ms silence timeout; the frame at
    // 240 ms moved it past the 200 ms heartbeat.
    assert_eq!(machine.step(WsInput::Tick, 100), [send(HEARTBEAT_FRAME)]);
    assert_eq!(machine.step(frame(0, HEARTBEAT_FRAME), 240), []);
    assert_eq!(machine.next_deadline_ms(), Some(200));
}

#[test]
fn silent_time_and_lost_sockets_answer_pending_requests_with_the_cause() {
    let mut machine = open_machine();
    machine.request(detach("s1"), 0).expect("open");
    assert_eq!(machine.step(WsInput::Tick, 100), [send(HEARTBEAT_FRAME)]);
    assert_eq!(
        machine.step(WsInput::Tick, 200),
        [timed_out("req-1"), send(HEARTBEAT_FRAME)]
    );
    assert_eq!(machine.next_deadline_ms(), Some(250));

    machine.request(detach("s1"), 200).expect("open");
    assert_eq!(
        machine.step(WsInput::Tick, 250),
        [
            close(1001, "Heartbeat timeout"),
            given_up(
                "req-2",
                ErrorKind::Disconnected,
                "WebSocket heartbeat timed out."
            ),
            state(ConnectionState::Reconnecting),
        ]
    );
    machine.step(WsInput::Tick, 300);
    machine.step(opened(1), 300);
    machine.request(detach("s1"), 300).expect("open");
    assert_eq!(
        machine.step(socket_closed(1), 400),
        [
            given_up(
                "req-3",
                ErrorKind::Disconnected,
                "WebSocket connection closed."
            ),
            state(ConnectionState::Reconnecting),
        ]
    );
    machine.step(WsInput::Tick, 500);
    machine.step(opened(2), 500);
    machine.request(detach("s1"), 500).expect("open");
    assert_eq!(
        machine.step(WsInput::Disconnect, 600),
        [
            close(1000, "Client disconnected"),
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
        assert_eq!(machine.step(frame(0, text), 1), [], "{text}");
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
        let queued = machine.request(request, 0).expect("open");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&queued.frame).expect("json"),
            expected
        );
    }
    assert_eq!(machine.next_deadline_ms(), Some(100));
}
