//! Sans-IO client engine: pure state machines that take explicit clocks and return effects.
//!
//! The driver in `client` performs the effects and feeds the results back as inputs, so every
//! rule here is testable without a socket, an HTTP client, or a clock.

pub mod catalog;
pub mod session;
pub mod ws;

use std::collections::BTreeMap;

use catalog::CatalogState;
use pie_protocol::ids::{SessionId, WsRequestId};
use pie_protocol::pi_sdk::{SessionLiveMessage, SessionUiDialogRequest};
use pie_protocol::session::{
    SessionCommand, SessionConfig, SessionSnapshot, SessionState, SessionTranscript,
    SessionUiResponse, SessionUiState,
};
use pie_protocol::ws::{WsErrorCode, WsServerMessage};
use session::{
    SessionEffect, SessionInput, SessionReadError, SessionStateMachine, TranscriptSyncState,
};
use ws::{ConnectionState, QueuedRequest, WsConfig, WsEffect, WsInput, WsRequest, WsStateMachine};

use crate::cache::{CachedTranscript, SessionResumeCursor};
use crate::{ClientError, ClockTime, ErrorKind, MonotonicMs};

/// Caller-initiated `/ws` request; `session:attach` and `session:detach` are managed by
/// [`Engine`] through [`EngineInput::Attach`] and [`EngineInput::Detach`].
#[derive(Clone, Debug, PartialEq)]
pub enum EngineRequest {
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
    /// Answer one extension dialog.
    UiResponse {
        /// Answer.
        response: SessionUiResponse,
        /// Session that owns the dialog.
        session_id: SessionId,
    },
}

impl EngineRequest {
    fn into_ws_request(self) -> WsRequest {
        match self {
            Self::Command {
                command,
                session_id,
            } => WsRequest::Command {
                command,
                session_id,
            },
            Self::Create { cwd } => WsRequest::Create { cwd },
            Self::UiResponse {
                response,
                session_id,
            } => WsRequest::UiResponse {
                response,
                session_id,
            },
        }
    }
}

/// Non-transcript fields of a [`SessionSnapshot`], handed to the shell when a snapshot arrives.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionSnapshotMeta {
    /// Runtime models, skills, and slash commands offered by this session.
    pub config: SessionConfig,
    /// Partial assistant reply of a run that is still streaming, or `None` when idle.
    pub live_message: Option<SessionLiveMessage>,
    /// Extension dialogs that still wait for an answer.
    pub pending_ui_requests: Vec<SessionUiDialogRequest>,
    /// Session this snapshot describes.
    pub session_id: SessionId,
    /// Live runtime state.
    pub state: SessionState,
    /// Extension chrome that survives a reconnect.
    pub ui: SessionUiState,
}

/// An event the driver feeds into [`Engine::step`].
#[derive(Clone, Debug)]
pub enum EngineInput {
    /// The host wants a connection.
    Connect,
    /// The host wants no connection.
    Disconnect,
    /// The host wants the socket attached to `session_id`, optionally seeded from `cached`.
    Attach {
        /// Session to attach.
        session_id: SessionId,
        /// Cached transcript for `session_id`, used to resume from its cursor.
        cached: Option<CachedTranscript>,
    },
    /// The host wants the socket detached from the session it holds.
    Detach,
    /// The socket of `generation` completed the handshake.
    SocketOpened {
        /// Generation from [`EngineEffect::OpenSocket`].
        generation: u64,
    },
    /// The socket of `generation` delivered the text frame `text`.
    SocketFrame {
        /// Generation from [`EngineEffect::OpenSocket`].
        generation: u64,
        /// Payload of the frame.
        text: String,
    },
    /// The socket of `generation` closed.
    SocketClosed {
        /// Generation from [`EngineEffect::OpenSocket`].
        generation: u64,
    },
    /// The driver finished the transcript read it started.
    TranscriptRead {
        /// Session the read ran for; a read for another session is stale.
        session_id: SessionId,
        /// Generation from [`EngineEffect::ReadTranscript`].
        generation: u64,
        /// The answer, or why there is none.
        result: Result<SessionTranscript, SessionReadError>,
    },
    /// Monotonic time advanced; a due timer fires now.
    Tick,
}

/// An action the driver performs for [`Engine`].
#[derive(Clone, Debug, PartialEq)]
pub enum EngineEffect {
    /// Open a socket; report its events with this `generation`.
    OpenSocket {
        /// Generation to echo back in [`EngineInput::SocketOpened`], [`EngineInput::SocketFrame`],
        /// and [`EngineInput::SocketClosed`].
        generation: u64,
    },
    /// Send a text frame on the open socket.
    SendFrame(String),
    /// Close the connecting or open socket of `generation`.
    CloseSocket {
        /// Generation of the socket to close.
        generation: u64,
        /// WebSocket close code.
        code: u16,
        /// WebSocket close reason.
        reason: &'static str,
    },
    /// Read the transcript over HTTP and answer with [`EngineInput::TranscriptRead`].
    ReadTranscript {
        /// Session to read.
        session_id: SessionId,
        /// Generation to echo back.
        generation: u64,
        /// Cursor to resume from, or `None` to read the whole transcript.
        cursor: Option<SessionResumeCursor>,
    },
    /// Answer the caller that awaits this request.
    Respond {
        /// Request to answer.
        request_id: WsRequestId,
        /// The reply, or the failure.
        result: Result<Box<WsServerMessage>, ClientError>,
    },
    /// A push message the core does not consume; the shells decide what to show.
    Notification(Box<WsServerMessage>),
    /// Non-transcript snapshot state for the attached session.
    SessionSnapshot(Box<SessionSnapshotMeta>),
    /// An automatic `session:attach` failed and needs shell attention.
    ///
    /// When the server answers `not_found`, the attach intent is dropped and the host must send
    /// [`EngineInput::Attach`] again to retry; every other failure keeps the intent.
    AttachFailed {
        /// Session that failed to attach.
        session_id: SessionId,
        /// Failure returned by the server or transport.
        error: ClientError,
    },
    /// The connection state changed.
    ConnectionChanged(ConnectionState),
    /// The catalog changed.
    CatalogChanged,
    /// The transcript or its synchronization state changed.
    TranscriptChanged,
    /// A socket closed before it opened; the driver checks whether the auth expired.
    HandshakeFailed {
        /// Generation of the socket that failed.
        generation: u64,
    },
}

/// Internal `session:attach` / `session:detach` request owned by [`Engine`].
#[derive(Clone, Debug, Eq, PartialEq)]
enum InternalRequest {
    Attach(SessionId),
    Detach(SessionId),
}

/// The session id carried by a session-scoped push, or `None` for global messages.
fn push_session_id(message: &WsServerMessage) -> Option<&SessionId> {
    match message {
        WsServerMessage::SessionSnapshot { session_id, .. }
        | WsServerMessage::SessionReplaced { session_id, .. }
        | WsServerMessage::SessionTranscript { session_id, .. }
        | WsServerMessage::SessionState { session_id, .. }
        | WsServerMessage::SessionEvent { session_id, .. }
        | WsServerMessage::SessionUiRequest { session_id, .. }
        | WsServerMessage::SessionUiResolved { session_id, .. }
        | WsServerMessage::SessionExtensionError { session_id, .. }
        | WsServerMessage::SessionClosed { session_id, .. } => Some(session_id),
        _ => None,
    }
}

/// The `/ws` connection, the catalog, and the attached session, coordinated.
#[derive(Debug)]
pub struct Engine {
    ws: WsStateMachine,
    session: SessionStateMachine,
    catalog: CatalogState,
    attached: Option<SessionId>,
    server_attached: Option<SessionId>,
    internal_requests: BTreeMap<WsRequestId, InternalRequest>,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new(WsConfig::default())
    }
}

impl Engine {
    /// A disconnected core configured with `config`.
    #[must_use]
    pub fn new(config: WsConfig) -> Self {
        Self {
            ws: WsStateMachine::new(config),
            session: SessionStateMachine::default(),
            catalog: CatalogState::default(),
            attached: None,
            server_attached: None,
            internal_requests: BTreeMap::new(),
        }
    }

    /// The connection state.
    #[must_use]
    pub fn connection(&self) -> ConnectionState {
        self.ws.state()
    }

    /// The catalog as the server last described it.
    #[must_use]
    pub fn catalog(&self) -> &CatalogState {
        &self.catalog
    }

    /// The transcript machine of the attached session.
    #[must_use]
    pub fn session(&self) -> &SessionStateMachine {
        &self.session
    }

    /// The session the host asked for, which survives reconnects.
    #[must_use]
    pub fn attached(&self) -> Option<&SessionId> {
        self.attached.as_ref()
    }

    /// The earliest monotonic time at which [`EngineInput::Tick`] changes something.
    #[must_use]
    pub fn next_deadline_ms(&self) -> Option<MonotonicMs> {
        self.ws.next_deadline_ms()
    }

    /// Places a caller-initiated `request` on the open socket.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NotConnected`] when no socket is open.
    pub fn request(
        &mut self,
        request: EngineRequest,
        now: MonotonicMs,
    ) -> Result<QueuedRequest, ClientError> {
        self.ws.request(request.into_ws_request(), now)
    }

    /// Applies `input` at `clock` and returns what the driver must do.
    pub fn step(&mut self, input: EngineInput, clock: ClockTime) -> Vec<EngineEffect> {
        let mut effects = Vec::new();
        match input {
            EngineInput::Connect => {
                let ws_effects = self.ws.step(WsInput::Connect, clock.monotonic_ms);
                self.interpret(ws_effects, clock, &mut effects);
            }
            EngineInput::Disconnect => {
                let ws_effects = self.ws.step(WsInput::Disconnect, clock.monotonic_ms);
                self.interpret(ws_effects, clock, &mut effects);
            }
            EngineInput::Attach { session_id, cached } => {
                self.switch_session(session_id, cached, clock.monotonic_ms, &mut effects);
            }
            EngineInput::Detach => self.detach_session(clock.monotonic_ms, &mut effects),
            EngineInput::SocketOpened { generation } => {
                let ws_effects = self
                    .ws
                    .step(WsInput::Opened { generation }, clock.monotonic_ms);
                self.interpret(ws_effects, clock, &mut effects);
            }
            EngineInput::SocketFrame { generation, text } => {
                let ws_effects = self
                    .ws
                    .step(WsInput::Frame { generation, text }, clock.monotonic_ms);
                self.interpret(ws_effects, clock, &mut effects);
            }
            EngineInput::SocketClosed { generation } => {
                let ws_effects = self
                    .ws
                    .step(WsInput::Closed { generation }, clock.monotonic_ms);
                self.interpret(ws_effects, clock, &mut effects);
            }
            EngineInput::TranscriptRead {
                session_id,
                generation,
                result,
            } => {
                if self.attached.as_ref() != Some(&session_id) {
                    return effects;
                }
                let outcome = self.session.step(
                    SessionInput::ReadFinished { generation, result },
                    clock.epoch_ms,
                );
                if outcome.changed {
                    effects.push(EngineEffect::TranscriptChanged);
                }
                self.interpret_session(outcome.effects, clock.monotonic_ms, &mut effects);
            }
            EngineInput::Tick => {
                let ws_effects = self.ws.step(WsInput::Tick, clock.monotonic_ms);
                self.interpret(ws_effects, clock, &mut effects);
            }
        }
        effects
    }

    fn switch_session(
        &mut self,
        session_id: SessionId,
        cached: Option<CachedTranscript>,
        now: MonotonicMs,
        effects: &mut Vec<EngineEffect>,
    ) {
        if self.attached.as_ref() == Some(&session_id) {
            if cached.is_some() && self.session.transcript().is_none() {
                self.session.reset(cached);
                effects.push(EngineEffect::TranscriptChanged);
            }
            if self.server_attached.as_ref() != Some(&session_id) {
                self.attach(now, effects);
            }
            return;
        }
        if let Some(prev_id) = self.server_attached.take() {
            self.send_internal(
                InternalRequest::Detach(prev_id.clone()),
                WsRequest::Detach {
                    session_id: prev_id,
                },
                now,
                effects,
            );
        }
        self.attached = Some(session_id);
        let had_state = self.session.transcript().is_some()
            || !matches!(self.session.sync(), TranscriptSyncState::Synced);
        let has_cached = cached.is_some();
        self.session.reset(cached);
        if had_state || has_cached {
            effects.push(EngineEffect::TranscriptChanged);
        }
        self.attach(now, effects);
    }

    fn detach_session(&mut self, now: MonotonicMs, effects: &mut Vec<EngineEffect>) {
        let previous = self.attached.take();
        let server_id = self.server_attached.take();
        if let Some(session_id) = server_id.or(previous) {
            self.send_internal(
                InternalRequest::Detach(session_id.clone()),
                WsRequest::Detach { session_id },
                now,
                effects,
            );
        }
        let had_state = self.session.transcript().is_some()
            || !matches!(self.session.sync(), TranscriptSyncState::Synced);
        self.session.reset(None);
        if had_state {
            effects.push(EngineEffect::TranscriptChanged);
        }
    }

    fn interpret(
        &mut self,
        ws_effects: Vec<WsEffect>,
        clock: ClockTime,
        effects: &mut Vec<EngineEffect>,
    ) {
        for effect in ws_effects {
            match effect {
                WsEffect::Connect { generation } => {
                    effects.push(EngineEffect::OpenSocket { generation });
                }
                WsEffect::Send(text) => effects.push(EngineEffect::SendFrame(text)),
                WsEffect::Close {
                    generation,
                    code,
                    reason,
                } => {
                    effects.push(EngineEffect::CloseSocket {
                        generation,
                        code,
                        reason,
                    });
                }
                WsEffect::State(state) => {
                    effects.push(EngineEffect::ConnectionChanged(state));
                    self.server_attached = None;
                    if state == ConnectionState::Open {
                        // A fresh socket knows no session, so the intent re-attaches it.
                        self.attach(clock.monotonic_ms, effects);
                    } else {
                        let outcome = self
                            .session
                            .step(SessionInput::ConnectionLost, clock.epoch_ms);
                        if outcome.changed {
                            effects.push(EngineEffect::TranscriptChanged);
                        }
                    }
                }
                WsEffect::HandshakeFailed { generation } => {
                    effects.push(EngineEffect::HandshakeFailed { generation });
                }
                WsEffect::Response { request_id, result } => {
                    if let Some(internal) = self.internal_requests.remove(&request_id) {
                        self.handle_internal_response(internal, result, clock, effects);
                    } else {
                        if let Ok(reply) = &result {
                            self.handle_caller_reply(reply, clock, effects);
                        }
                        effects.push(EngineEffect::Respond { request_id, result });
                    }
                }
                WsEffect::Push(message) => self.handle_push(message, clock, effects),
            }
        }
    }

    fn handle_internal_response(
        &mut self,
        internal: InternalRequest,
        result: Result<Box<WsServerMessage>, ClientError>,
        clock: ClockTime,
        effects: &mut Vec<EngineEffect>,
    ) {
        match internal {
            InternalRequest::Detach(session_id) => {
                if self.server_attached.as_ref() == Some(&session_id) {
                    self.server_attached = None;
                }
                if let Err(error) = result {
                    tracing::debug!(
                        session_id = session_id.as_str(),
                        error = %error,
                        "internal session:detach failed"
                    );
                }
            }
            InternalRequest::Attach(session_id) => match result {
                Ok(reply) => {
                    if self.attached.as_ref() != Some(&session_id) {
                        // The host switched away while this attach was in flight; clean up on the
                        // server instead of applying a stale snapshot.
                        if matches!(*reply, WsServerMessage::SessionAttached { .. }) {
                            self.send_internal(
                                InternalRequest::Detach(session_id.clone()),
                                WsRequest::Detach { session_id },
                                clock.monotonic_ms,
                                effects,
                            );
                        }
                        return;
                    }
                    if let WsServerMessage::SessionAttached { snapshot, .. } = *reply {
                        self.server_attached = Some(snapshot.session_id.clone());
                        self.apply_snapshot(*snapshot, clock, effects);
                    }
                }
                Err(error) => {
                    if self.attached.as_ref() != Some(&session_id) {
                        return;
                    }
                    match error.kind() {
                        ErrorKind::WsError {
                            code: WsErrorCode::AlreadyAttached,
                        } => {
                            self.server_attached = Some(session_id);
                        }
                        ErrorKind::WsError {
                            code: WsErrorCode::NotFound,
                        } => {
                            self.attached = None;
                            self.server_attached = None;
                            effects.push(EngineEffect::AttachFailed { session_id, error });
                        }
                        ErrorKind::Disconnected | ErrorKind::Closed => {}
                        _ => {
                            self.session.set_sync_error(error.message().to_owned());
                            effects.push(EngineEffect::TranscriptChanged);
                            effects.push(EngineEffect::AttachFailed { session_id, error });
                        }
                    }
                }
            },
        }
    }

    fn handle_caller_reply(
        &mut self,
        reply: &WsServerMessage,
        clock: ClockTime,
        effects: &mut Vec<EngineEffect>,
    ) {
        if let WsServerMessage::SessionCreated { snapshot, .. } = reply {
            self.attached = Some(snapshot.session_id.clone());
            self.server_attached = Some(snapshot.session_id.clone());
            self.session.reset(None);
            self.apply_snapshot(snapshot.as_ref().clone(), clock, effects);
        }
    }

    fn handle_push(
        &mut self,
        message: Box<WsServerMessage>,
        clock: ClockTime,
        effects: &mut Vec<EngineEffect>,
    ) {
        if let Some(session_id) = push_session_id(&message)
            && self.attached.as_ref() != Some(session_id)
        {
            return;
        }
        match *message {
            WsServerMessage::CatalogSnapshot { snapshot } => {
                self.catalog.replace(snapshot);
                effects.push(EngineEffect::CatalogChanged);
            }
            WsServerMessage::CatalogUpsert { session } => {
                self.catalog.upsert(session);
                effects.push(EngineEffect::CatalogChanged);
            }
            WsServerMessage::CatalogRemove { id } => {
                self.catalog.remove(&id);
                effects.push(EngineEffect::CatalogChanged);
            }
            WsServerMessage::SessionSnapshot {
                session_id,
                snapshot,
            } => {
                self.server_attached = Some(session_id);
                self.apply_snapshot(*snapshot, clock, effects);
            }
            WsServerMessage::SessionTranscript { transcript, .. } => {
                let outcome = self
                    .session
                    .step(SessionInput::Transcript { transcript }, clock.epoch_ms);
                if outcome.changed {
                    effects.push(EngineEffect::TranscriptChanged);
                }
                self.interpret_session(outcome.effects, clock.monotonic_ms, effects);
            }
            WsServerMessage::SessionReplaced {
                next_session_id,
                session_id,
            } => {
                self.attached = Some(next_session_id.clone());
                self.server_attached = Some(next_session_id.clone());
                self.session.reset(None);
                effects.push(EngineEffect::TranscriptChanged);
                effects.push(EngineEffect::Notification(Box::new(
                    WsServerMessage::SessionReplaced {
                        next_session_id,
                        session_id,
                    },
                )));
            }
            WsServerMessage::SessionClosed {
                message,
                session_id,
            } => {
                self.attached = None;
                self.server_attached = None;
                let outcome = self
                    .session
                    .step(SessionInput::ConnectionLost, clock.epoch_ms);
                if outcome.changed {
                    effects.push(EngineEffect::TranscriptChanged);
                }
                effects.push(EngineEffect::Notification(Box::new(
                    WsServerMessage::SessionClosed {
                        message,
                        session_id,
                    },
                )));
            }
            other => effects.push(EngineEffect::Notification(Box::new(other))),
        }
    }

    fn apply_snapshot(
        &mut self,
        snapshot: SessionSnapshot,
        clock: ClockTime,
        effects: &mut Vec<EngineEffect>,
    ) {
        let SessionSnapshot {
            config,
            live_message,
            pending_ui_requests,
            session_id,
            state,
            transcript,
            ui,
        } = snapshot;
        effects.push(EngineEffect::SessionSnapshot(Box::new(
            SessionSnapshotMeta {
                config,
                live_message,
                pending_ui_requests,
                session_id,
                state,
                ui,
            },
        )));
        let outcome = self
            .session
            .step(SessionInput::Snapshot { transcript }, clock.epoch_ms);
        if outcome.changed {
            effects.push(EngineEffect::TranscriptChanged);
        }
        self.interpret_session(outcome.effects, clock.monotonic_ms, effects);
    }

    fn interpret_session(
        &mut self,
        session_effects: Vec<SessionEffect>,
        now: MonotonicMs,
        effects: &mut Vec<EngineEffect>,
    ) {
        for effect in session_effects {
            match effect {
                SessionEffect::ReadTranscript { generation, cursor } => {
                    if let Some(session_id) = self.attached.clone() {
                        effects.push(EngineEffect::ReadTranscript {
                            session_id,
                            generation,
                            cursor,
                        });
                    }
                }
                // The server no longer knows this socket, so attaching is the only way back.
                SessionEffect::Reattach { .. } => {
                    self.server_attached = None;
                    self.attach(now, effects);
                }
            }
        }
    }

    /// Sends `session:attach` for the session the host asked for, resuming from the cache.
    fn attach(&mut self, now: MonotonicMs, effects: &mut Vec<EngineEffect>) {
        let Some(session_id) = self.attached.clone() else {
            return;
        };
        let cursor = self.session.cursor();
        self.send_internal(
            InternalRequest::Attach(session_id.clone()),
            WsRequest::Attach {
                entries_version: cursor.as_ref().map(|cursor| cursor.entries_version.clone()),
                session_id,
                since: cursor.map(|cursor| cursor.since),
            },
            now,
            effects,
        );
    }

    fn send_internal(
        &mut self,
        internal: InternalRequest,
        request: WsRequest,
        now: MonotonicMs,
        effects: &mut Vec<EngineEffect>,
    ) {
        // Without an open socket the intent waits: `Connect` re-attaches on open.
        if let Ok(queued) = self.ws.request(request, now) {
            self.internal_requests.insert(queued.request_id, internal);
            effects.push(EngineEffect::SendFrame(queued.frame));
        }
    }
}
