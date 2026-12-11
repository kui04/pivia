//! Connection lifecycle of the `/ws` socket: heartbeat, silence timeout, reconnect backoff, and
//! the request table that correlates requests with their replies.

use std::collections::BTreeMap;
use std::num::NonZeroU64;

use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId, SessionId, WsRequestId};
use pie_protocol::session::{SessionCommand, SessionUiResponse};
use pie_protocol::ws::{WsClientMessage, WsServerMessage};
use pie_protocol::{WS_HEARTBEAT_INTERVAL_MS, WS_HEARTBEAT_TIMEOUT_MS};

use crate::{ClientError, ErrorKind, MonotonicMs};

/// Base of the reconnect backoff; each attempt doubles it up to [`WS_RECONNECT_MAX_DELAY_MS`].
pub const WS_RECONNECT_BASE_DELAY_MS: u64 = 500;

/// Cap of the reconnect backoff.
pub const WS_RECONNECT_MAX_DELAY_MS: u64 = 15_000;

/// Time a request waits for its reply before the client gives up.
pub const WS_REQUEST_TIMEOUT_MS: u64 = 30_000;

/// Frame sent every [`WsConfig::heartbeat_interval_ms`] while the socket is open.
pub const HEARTBEAT_FRAME: &str = r#"{"type":"heartbeat"}"#;

/// WebSocket close code for a normal closure.
const WS_CLOSE_CODE_NORMAL: u16 = 1000;

/// WebSocket close code sent when the endpoint goes away after a heartbeat timeout.
const WS_CLOSE_CODE_GOING_AWAY: u16 = 1001;

/// Durations of the connection lifecycle, as positive monotonic milliseconds.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WsConfig {
    /// Time between two heartbeat frames.
    pub heartbeat_interval_ms: NonZeroU64,
    /// Silence of the open socket after which the client closes it and reconnects.
    pub heartbeat_timeout_ms: NonZeroU64,
    /// Delay of the first reconnect attempt.
    pub reconnect_base_delay_ms: NonZeroU64,
    /// Delay that the backoff never exceeds.
    pub reconnect_max_delay_ms: NonZeroU64,
    /// Time a request waits for its reply.
    pub request_timeout_ms: NonZeroU64,
}

impl Default for WsConfig {
    fn default() -> Self {
        Self {
            heartbeat_interval_ms: const {
                NonZeroU64::new(WS_HEARTBEAT_INTERVAL_MS).expect("non-zero default")
            },
            heartbeat_timeout_ms: const {
                NonZeroU64::new(WS_HEARTBEAT_TIMEOUT_MS).expect("non-zero default")
            },
            reconnect_base_delay_ms: const {
                NonZeroU64::new(WS_RECONNECT_BASE_DELAY_MS).expect("non-zero default")
            },
            reconnect_max_delay_ms: const {
                NonZeroU64::new(WS_RECONNECT_MAX_DELAY_MS).expect("non-zero default")
            },
            request_timeout_ms: const {
                NonZeroU64::new(WS_REQUEST_TIMEOUT_MS).expect("non-zero default")
            },
        }
    }
}

/// A request without its correlation id; [`WsStateMachine::request`] assigns the id.
#[derive(Clone, Debug, PartialEq)]
pub enum WsRequest {
    /// Attach the socket to an existing session.
    Attach {
        /// Version of the entries the client already holds, so the server answers with a slice.
        entries_version: Option<SessionEntriesVersion>,
        /// Session to attach.
        session_id: SessionId,
        /// Resume after this entry; an unknown id yields a full transcript.
        since: Option<SessionEntryId>,
    },
    /// Run one command on an attached session.
    Command {
        /// Command to run.
        command: SessionCommand,
        /// Attached session.
        session_id: SessionId,
    },
    /// Create a session and attach the socket to it.
    Create {
        /// Absolute directory the session runs in; it must exist.
        cwd: String,
    },
    /// Detach the socket from a session.
    Detach {
        /// Session to detach.
        session_id: SessionId,
    },
    /// Answer one extension dialog.
    UiResponse {
        /// Answer.
        response: SessionUiResponse,
        /// Session that owns the dialog.
        session_id: SessionId,
    },
}

impl WsRequest {
    fn into_message(self, request_id: WsRequestId) -> WsClientMessage {
        match self {
            Self::Attach {
                entries_version,
                session_id,
                since,
            } => WsClientMessage::SessionAttach {
                entries_version,
                request_id,
                session_id,
                since,
            },
            Self::Command {
                command,
                session_id,
            } => WsClientMessage::SessionCommand {
                command,
                request_id,
                session_id,
            },
            Self::Create { cwd } => WsClientMessage::SessionCreate { cwd, request_id },
            Self::Detach { session_id } => WsClientMessage::SessionDetach {
                request_id,
                session_id,
            },
            Self::UiResponse {
                response,
                session_id,
            } => WsClientMessage::SessionUiResponse {
                request_id,
                response,
                session_id,
            },
        }
    }
}

/// A request that the machine placed on the open socket.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueuedRequest {
    /// Frame to send.
    pub frame: String,
    /// Id under which [`WsEffect::Response`] answers the request.
    pub request_id: WsRequestId,
}

/// Connection state as the shells see it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConnectionState {
    /// No socket, and no reconnect pending.
    Closed,
    /// A socket is connecting.
    Connecting,
    /// A socket is open and heartbeats flow.
    Open,
    /// A socket was lost and a reconnect is pending.
    Reconnecting,
}

/// Events the driver feeds into [`WsStateMachine::step`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WsInput {
    /// The host wants a connection; no effect while connecting or open.
    Connect,
    /// The host wants no connection; no reconnect follows until the next `Connect`.
    Disconnect,
    /// The socket of `generation` completed the handshake.
    Opened {
        /// Generation of the socket, as given by [`WsEffect::Connect`].
        generation: u64,
    },
    /// The socket of `generation` delivered the text frame `text`.
    Frame {
        /// Generation of the socket, as given by [`WsEffect::Connect`].
        generation: u64,
        /// Payload of the frame.
        text: String,
    },
    /// The socket of `generation` closed, after it opened or before.
    Closed {
        /// Generation of the socket, as given by [`WsEffect::Connect`].
        generation: u64,
    },
    /// Monotonic time advanced; a due timer fires now.
    Tick,
}

/// Actions the driver performs for [`WsStateMachine`].
#[derive(Clone, Debug, PartialEq)]
pub enum WsEffect {
    /// Open a socket; report its events with this `generation`.
    Connect {
        /// Generation to echo back in [`WsInput::Opened`], [`WsInput::Frame`], and
        /// [`WsInput::Closed`].
        generation: u64,
    },
    /// Send a text frame on the open socket.
    Send(String),
    /// Close the connecting or open socket of `generation`.
    Close {
        /// Generation of the socket to close.
        generation: u64,
        /// WebSocket close code.
        code: u16,
        /// WebSocket close reason.
        reason: &'static str,
    },
    /// A request was answered, or given up: timed out, disconnected, or rejected.
    Response {
        /// Request that this answers.
        request_id: WsRequestId,
        /// The reply, or the failure.
        result: Result<Box<WsServerMessage>, ClientError>,
    },
    /// A frame that answers no request: a catalog or session push, or a `ws:error` without a
    /// `request_id`.
    Push(Box<WsServerMessage>),
    /// The connection state changed.
    State(ConnectionState),
    /// A socket closed before it opened; the driver checks whether the auth expired.
    HandshakeFailed {
        /// Generation of the socket that failed.
        generation: u64,
    },
}

/// The request a reply answers; `None` for a push or a heartbeat.
fn replied_request(message: &WsServerMessage) -> Option<&WsRequestId> {
    match message {
        WsServerMessage::Error { request_id, .. } => request_id.as_ref(),
        WsServerMessage::SessionAttached { request_id, .. }
        | WsServerMessage::SessionCommandResult { request_id, .. }
        | WsServerMessage::SessionCreated { request_id, .. }
        | WsServerMessage::SessionDetached { request_id, .. }
        | WsServerMessage::SessionUiResponseResult { request_id, .. } => Some(request_id),
        _ => None,
    }
}

/// The socket the machine currently treats as active.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ActiveSocket {
    generation: u64,
    opened: bool,
}

/// Heartbeat cadence and silence deadline of the open socket.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Heartbeat {
    next_send_ms: MonotonicMs,
    silence_deadline_ms: MonotonicMs,
}

/// The `/ws` connection lifecycle without any I/O.
#[derive(Clone, Debug)]
pub struct WsStateMachine {
    config: WsConfig,
    state: ConnectionState,
    active: Option<ActiveSocket>,
    next_generation: u64,
    intentional_disconnect: bool,
    reconnect_attempt: u32,
    reconnect_at_ms: Option<MonotonicMs>,
    heartbeat: Option<Heartbeat>,
    /// Requests on the open socket, with the monotonic time when each one gives up.
    pending: BTreeMap<WsRequestId, MonotonicMs>,
    next_request_seq: u64,
}

impl Default for WsStateMachine {
    fn default() -> Self {
        Self::new(WsConfig::default())
    }
}

impl WsStateMachine {
    /// A disconnected machine configured with `config`.
    #[must_use]
    pub fn new(config: WsConfig) -> Self {
        Self {
            config,
            state: ConnectionState::Closed,
            active: None,
            next_generation: 0,
            intentional_disconnect: false,
            reconnect_attempt: 0,
            reconnect_at_ms: None,
            heartbeat: None,
            pending: BTreeMap::new(),
            next_request_seq: 0,
        }
    }

    /// The connection state.
    #[must_use]
    pub fn state(&self) -> ConnectionState {
        self.state
    }

    /// The earliest monotonic time at which [`WsInput::Tick`] changes something.
    #[must_use]
    pub fn next_deadline_ms(&self) -> Option<MonotonicMs> {
        let heartbeat = self
            .heartbeat
            .map(|heartbeat| heartbeat.next_send_ms.min(heartbeat.silence_deadline_ms));
        let next_give_up_ms = self.pending.values().copied().min();
        // ! `Option::min` returns `None` as soon as either side is `None`, so it cannot merge
        // ! these timers: with one of them unset, the driver would get no deadline at all.
        [self.reconnect_at_ms, heartbeat, next_give_up_ms]
            .into_iter()
            .flatten()
            .min()
    }

    /// Places `request` on the open socket.
    ///
    /// Returns the frame to send and the id under which [`WsEffect::Response`] answers it.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NotConnected`] when no socket is open.
    ///
    /// # Panics
    ///
    /// Panics when the formatted `req-N` id or the serialized frame fail, which the protocol
    /// contract rules out.
    pub fn request(
        &mut self,
        request: WsRequest,
        now: MonotonicMs,
    ) -> Result<QueuedRequest, ClientError> {
        if self.state != ConnectionState::Open {
            return Err(ClientError::new(ErrorKind::NotConnected));
        }
        self.next_request_seq += 1;
        let request_id = WsRequestId::parse(format!("req-{}", self.next_request_seq))
            .expect("a formatted req-N id is never empty");
        let frame = serde_json::to_string(&request.into_message(request_id.clone()))
            .expect("protocol messages always serialize");
        self.pending.insert(
            request_id.clone(),
            now.saturating_add(self.config.request_timeout_ms.get()),
        );
        Ok(QueuedRequest { frame, request_id })
    }

    /// Applies `input` at monotonic time `now` and returns what the driver must do.
    pub fn step(&mut self, input: WsInput, now: MonotonicMs) -> Vec<WsEffect> {
        let mut effects = Vec::new();
        match input {
            WsInput::Connect => self.connect(&mut effects),
            WsInput::Disconnect => self.disconnect(&mut effects),
            WsInput::Opened { generation } => {
                if self.is_connecting(generation) {
                    self.opened(now, &mut effects);
                }
            }
            WsInput::Frame { generation, text } => {
                if self.is_open(generation) {
                    self.frame_received(&text, now, &mut effects);
                } else if self.is_connecting(generation) {
                    tracing::warn!(
                        generation,
                        bytes = text.len(),
                        "ignored a websocket frame received before the socket opened"
                    );
                }
            }
            WsInput::Closed { generation } => {
                if self.is_active(generation) {
                    self.closed(generation, now, &mut effects);
                }
            }
            WsInput::Tick => self.tick(now, &mut effects),
        }
        effects
    }

    fn is_active(&self, generation: u64) -> bool {
        self.active
            .is_some_and(|active| active.generation == generation)
    }

    fn is_connecting(&self, generation: u64) -> bool {
        self.active
            .is_some_and(|active| active.generation == generation && !active.opened)
    }

    fn is_open(&self, generation: u64) -> bool {
        self.active
            .is_some_and(|active| active.generation == generation && active.opened)
    }

    fn connect(&mut self, effects: &mut Vec<WsEffect>) {
        self.intentional_disconnect = false;
        if matches!(
            self.state,
            ConnectionState::Open | ConnectionState::Connecting
        ) {
            return;
        }
        self.reconnect_at_ms = None;
        self.open_socket(effects);
    }

    fn disconnect(&mut self, effects: &mut Vec<WsEffect>) {
        self.intentional_disconnect = true;
        self.reconnect_at_ms = None;
        self.heartbeat = None;
        self.reconnect_attempt = 0;
        if let Some(active) = self.active.take() {
            effects.push(WsEffect::Close {
                generation: active.generation,
                code: WS_CLOSE_CODE_NORMAL,
                reason: "Client disconnected",
            });
        }
        self.give_up_pending(&ErrorKind::Closed, "The client disconnected.", effects);
        self.set_state(ConnectionState::Closed, effects);
    }

    /// Answers every pending request with `kind` and `reason`; their connection is gone.
    fn give_up_pending(&mut self, kind: &ErrorKind, reason: &str, effects: &mut Vec<WsEffect>) {
        for request_id in std::mem::take(&mut self.pending).into_keys() {
            effects.push(WsEffect::Response {
                request_id,
                result: Err(ClientError::with_message(kind.clone(), reason)),
            });
        }
    }

    fn open_socket(&mut self, effects: &mut Vec<WsEffect>) {
        let generation = self.next_generation;
        self.next_generation += 1;
        self.active = Some(ActiveSocket {
            generation,
            opened: false,
        });
        self.set_state(ConnectionState::Connecting, effects);
        effects.push(WsEffect::Connect { generation });
    }

    fn opened(&mut self, now: MonotonicMs, effects: &mut Vec<WsEffect>) {
        let Some(active) = self.active.as_mut() else {
            return;
        };
        active.opened = true;
        self.reconnect_attempt = 0;
        self.set_state(ConnectionState::Open, effects);
        self.heartbeat = Some(Heartbeat {
            next_send_ms: now.saturating_add(self.config.heartbeat_interval_ms.get()),
            silence_deadline_ms: now.saturating_add(self.config.heartbeat_timeout_ms.get()),
        });
    }

    fn frame_received(&mut self, text: &str, now: MonotonicMs, effects: &mut Vec<WsEffect>) {
        if let Some(heartbeat) = &mut self.heartbeat {
            heartbeat.silence_deadline_ms =
                now.saturating_add(self.config.heartbeat_timeout_ms.get());
        }
        let Ok(message) = serde_json::from_str::<WsServerMessage>(text) else {
            tracing::warn!(
                bytes = text.len(),
                "ignored a websocket frame that does not match the protocol"
            );
            return;
        };
        let answered = replied_request(&message).cloned();
        if let Some(request_id) = answered
            && self.pending.remove(&request_id).is_some()
        {
            let result = match message {
                WsServerMessage::Error { code, message, .. } => Err(ClientError::with_message(
                    ErrorKind::WsError { code },
                    message,
                )),
                reply => Ok(Box::new(reply)),
            };
            effects.push(WsEffect::Response { request_id, result });
            return;
        }
        match message {
            WsServerMessage::Heartbeat {} => {}
            WsServerMessage::Error {
                request_id: Some(request_id),
                ..
            } => {
                tracing::debug!(
                    request_id = request_id.as_str(),
                    "dropped a ws:error for an unknown or already-answered request"
                );
            }
            WsServerMessage::Error {
                request_id: None, ..
            } => effects.push(WsEffect::Push(Box::new(message))),
            // A reply to an unknown id was answered already, or was never sent.
            reply if replied_request(&reply).is_some() => {}
            push => effects.push(WsEffect::Push(Box::new(push))),
        }
    }

    fn closed(&mut self, generation: u64, now: MonotonicMs, effects: &mut Vec<WsEffect>) {
        let Some(active) = self.active.take() else {
            return;
        };
        self.heartbeat = None;
        self.give_up_pending(
            &ErrorKind::Disconnected,
            "WebSocket connection closed.",
            effects,
        );
        if self.intentional_disconnect {
            self.set_state(ConnectionState::Closed, effects);
            return;
        }
        self.schedule_reconnect(now, effects);
        if !active.opened {
            effects.push(WsEffect::HandshakeFailed { generation });
        }
    }

    fn schedule_reconnect(&mut self, now: MonotonicMs, effects: &mut Vec<WsEffect>) {
        let delay_ms = self
            .config
            .reconnect_base_delay_ms
            .get()
            .saturating_mul(2_u64.saturating_pow(self.reconnect_attempt))
            .min(self.config.reconnect_max_delay_ms.get());
        self.reconnect_at_ms = Some(now.saturating_add(delay_ms));
        self.reconnect_attempt = self.reconnect_attempt.saturating_add(1);
        self.set_state(ConnectionState::Reconnecting, effects);
    }

    fn tick(&mut self, now: MonotonicMs, effects: &mut Vec<WsEffect>) {
        if self
            .reconnect_at_ms
            .is_some_and(|reconnect_at_ms| reconnect_at_ms <= now)
        {
            self.reconnect_at_ms = None;
            if !self.intentional_disconnect {
                self.open_socket(effects);
            }
            return;
        }
        let given_up: Vec<WsRequestId> = self
            .pending
            .iter()
            .filter(|(_, give_up_at_ms)| **give_up_at_ms <= now)
            .map(|(request_id, _)| request_id.clone())
            .collect();
        for request_id in given_up {
            self.pending.remove(&request_id);
            effects.push(WsEffect::Response {
                request_id,
                result: Err(ClientError::new(ErrorKind::Timeout)),
            });
        }
        let Some(heartbeat) = self.heartbeat.as_mut() else {
            return;
        };
        if heartbeat.silence_deadline_ms <= now {
            self.heartbeat = None;
            // A half-open socket may never report its close, so the socket is dropped here and
            // its later `Closed` input counts as stale.
            if let Some(active) = self.active.take() {
                // FIXME(wasm): browser WebSocket.close() only allows 1000 or 3000..=4999 and
                // throws JS InvalidAccessError for 1001 (GOING_AWAY); normalize in the WASM
                // adapter or switch to 1000/4000.
                effects.push(WsEffect::Close {
                    generation: active.generation,
                    code: WS_CLOSE_CODE_GOING_AWAY,
                    reason: "Heartbeat timeout",
                });
            }
            self.give_up_pending(
                &ErrorKind::Disconnected,
                "WebSocket heartbeat timed out.",
                effects,
            );
            if !self.intentional_disconnect {
                self.schedule_reconnect(now, effects);
            }
        } else if heartbeat.next_send_ms <= now {
            heartbeat.next_send_ms = now.saturating_add(self.config.heartbeat_interval_ms.get());
            effects.push(WsEffect::Send(HEARTBEAT_FRAME.to_owned()));
        }
    }

    fn set_state(&mut self, state: ConnectionState, effects: &mut Vec<WsEffect>) {
        if self.state != state {
            self.state = state;
            effects.push(WsEffect::State(state));
        }
    }
}
