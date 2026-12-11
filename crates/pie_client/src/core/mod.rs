//! Sans-IO client core: pure state machines that take logical time and return effects.
//!
//! The driver in `transport` performs the effects and feeds the results back as inputs, so every
//! rule here is testable without a socket, an HTTP client, or a clock.

pub mod catalog;
pub mod session;
pub mod ws;

use catalog::CatalogState;
use pie_protocol::ids::{SessionId, WsRequestId};
use pie_protocol::session::SessionTranscript;
use pie_protocol::ws::WsServerMessage;
use session::{SessionEffect, SessionInput, SessionReadError, SessionStateMachine};
use ws::{ConnectionState, WsEffect, WsInput, WsRequest, WsStateMachine};

use crate::ClientError;
use crate::cache::SessionResumeCursor;

/// An event the driver feeds into [`DriverCore::step`].
#[derive(Clone, Debug)]
pub enum CoreInput {
    /// The host wants a connection.
    Connect,
    /// The host wants no connection.
    Disconnect,
    /// The host wants the socket attached to `session_id`.
    Attach {
        /// Session to attach.
        session_id: SessionId,
    },
    /// The host wants the socket detached from the session it holds.
    Detach,
    /// The socket of `generation` completed the handshake.
    SocketOpened {
        /// Generation from [`CoreEffect::OpenSocket`].
        generation: u64,
    },
    /// The socket of `generation` delivered the text frame `text`.
    SocketFrame {
        /// Generation from [`CoreEffect::OpenSocket`].
        generation: u64,
        /// Payload of the frame.
        text: String,
    },
    /// The socket of `generation` closed.
    SocketClosed {
        /// Generation from [`CoreEffect::OpenSocket`].
        generation: u64,
    },
    /// The driver finished the transcript read it started.
    TranscriptRead {
        /// Generation from [`CoreEffect::ReadTranscript`].
        generation: u64,
        /// The answer, or why there is none.
        result: Result<SessionTranscript, SessionReadError>,
    },
    /// Logical time advanced; a due timer fires now.
    Tick,
}

/// An action the driver performs for [`DriverCore`].
#[derive(Clone, Debug, PartialEq)]
pub enum CoreEffect {
    /// Open a socket; report its events with this `generation`.
    OpenSocket {
        /// Generation to echo back in [`CoreInput::SocketOpened`], [`CoreInput::SocketFrame`],
        /// and [`CoreInput::SocketClosed`].
        generation: u64,
    },
    /// Send a text frame on the open socket.
    SendFrame(String),
    /// Close the open socket.
    CloseSocket {
        /// WebSocket close code.
        code: u16,
        /// WebSocket close reason.
        reason: &'static str,
    },
    /// Read the transcript over HTTP and answer with [`CoreInput::TranscriptRead`].
    ReadTranscript {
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
    /// A message the core does not consume; the shells decide what to show.
    Notification(Box<WsServerMessage>),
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

/// The `/ws` connection, the catalog, and the attached session, coordinated.
#[derive(Debug)]
pub struct DriverCore {
    ws: WsStateMachine,
    session: SessionStateMachine,
    catalog: CatalogState,
    attached: Option<SessionId>,
}

impl Default for DriverCore {
    fn default() -> Self {
        Self {
            ws: WsStateMachine::new(ws::WsConfig::default()),
            session: SessionStateMachine::default(),
            catalog: CatalogState::default(),
            attached: None,
        }
    }
}

impl DriverCore {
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

    /// The earliest logical time at which [`CoreInput::Tick`] changes something.
    #[must_use]
    pub fn next_deadline_ms(&self) -> Option<u64> {
        self.ws.next_deadline_ms()
    }

    /// Applies `input` at logical time `now_ms` and returns what the driver must do.
    pub fn step(&mut self, input: CoreInput, now_ms: u64) -> Vec<CoreEffect> {
        let mut effects = Vec::new();
        match input {
            CoreInput::Connect => {
                let ws_effects = self.ws.step(WsInput::Connect, now_ms);
                self.interpret(ws_effects, now_ms, &mut effects);
            }
            CoreInput::Disconnect => {
                let ws_effects = self.ws.step(WsInput::Disconnect, now_ms);
                self.interpret(ws_effects, now_ms, &mut effects);
            }
            CoreInput::Attach { session_id } => {
                self.attached = Some(session_id);
                self.attach(now_ms, &mut effects);
            }
            CoreInput::Detach => {
                if let Some(session_id) = self.attached.take() {
                    self.request(WsRequest::Detach { session_id }, now_ms, &mut effects);
                }
            }
            CoreInput::SocketOpened { generation } => {
                let ws_effects = self.ws.step(WsInput::Opened { generation }, now_ms);
                self.interpret(ws_effects, now_ms, &mut effects);
            }
            CoreInput::SocketFrame { generation, text } => {
                let ws_effects = self.ws.step(WsInput::Frame { generation, text }, now_ms);
                self.interpret(ws_effects, now_ms, &mut effects);
            }
            CoreInput::SocketClosed { generation } => {
                let ws_effects = self.ws.step(WsInput::Closed { generation }, now_ms);
                self.interpret(ws_effects, now_ms, &mut effects);
            }
            CoreInput::TranscriptRead { generation, result } => {
                let session_effects = self
                    .session
                    .step(SessionInput::ReadFinished { generation, result }, now_ms);
                effects.push(CoreEffect::TranscriptChanged);
                self.interpret_session(session_effects, now_ms, &mut effects);
            }
            CoreInput::Tick => {
                let ws_effects = self.ws.step(WsInput::Tick, now_ms);
                self.interpret(ws_effects, now_ms, &mut effects);
            }
        }
        effects
    }

    fn interpret(&mut self, ws_effects: Vec<WsEffect>, now_ms: u64, effects: &mut Vec<CoreEffect>) {
        for effect in ws_effects {
            match effect {
                WsEffect::Connect { generation } => {
                    effects.push(CoreEffect::OpenSocket { generation });
                }
                WsEffect::Send(text) => effects.push(CoreEffect::SendFrame(text)),
                WsEffect::Close { code, reason } => {
                    effects.push(CoreEffect::CloseSocket { code, reason });
                }
                WsEffect::State(state) => {
                    effects.push(CoreEffect::ConnectionChanged(state));
                    if state == ConnectionState::Open {
                        // A fresh socket knows no session, so the intent re-attaches it.
                        self.attach(now_ms, effects);
                    } else {
                        self.session_lost(now_ms);
                    }
                }
                WsEffect::HandshakeFailed { generation } => {
                    effects.push(CoreEffect::HandshakeFailed { generation });
                }
                WsEffect::Response { request_id, result } => {
                    if let Ok(reply) = &result {
                        self.route(reply, now_ms, effects);
                    }
                    effects.push(CoreEffect::Respond { request_id, result });
                }
                WsEffect::Push(message) => self.route(&message, now_ms, effects),
            }
        }
    }

    /// Feeds the state of one server message into the machines that own it.
    fn route(&mut self, message: &WsServerMessage, now_ms: u64, effects: &mut Vec<CoreEffect>) {
        let transcript = match message {
            WsServerMessage::CatalogSnapshot { snapshot } => {
                self.catalog.replace(snapshot.clone());
                effects.push(CoreEffect::CatalogChanged);
                return;
            }
            WsServerMessage::CatalogUpsert { session } => {
                self.catalog.upsert(session.clone());
                effects.push(CoreEffect::CatalogChanged);
                return;
            }
            WsServerMessage::CatalogRemove { id } => {
                self.catalog.remove(id);
                effects.push(CoreEffect::CatalogChanged);
                return;
            }
            WsServerMessage::SessionAttached { snapshot, .. }
            | WsServerMessage::SessionCreated { snapshot, .. }
            | WsServerMessage::SessionSnapshot { snapshot, .. } => SessionInput::Snapshot {
                transcript: snapshot.transcript.clone(),
            },
            WsServerMessage::SessionTranscript { transcript, .. } => SessionInput::Transcript {
                transcript: transcript.clone(),
            },
            _ => {
                effects.push(CoreEffect::Notification(Box::new(message.clone())));
                return;
            }
        };
        let session_effects = self.session.step(transcript, now_ms);
        effects.push(CoreEffect::TranscriptChanged);
        self.interpret_session(session_effects, now_ms, effects);
    }

    fn interpret_session(
        &mut self,
        session_effects: Vec<SessionEffect>,
        now_ms: u64,
        effects: &mut Vec<CoreEffect>,
    ) {
        for effect in session_effects {
            match effect {
                SessionEffect::ReadTranscript { generation, cursor } => {
                    effects.push(CoreEffect::ReadTranscript { generation, cursor });
                }
                // The server no longer knows this socket, so attaching is the only way back.
                SessionEffect::Reattach { .. } => self.attach(now_ms, effects),
            }
        }
    }

    /// Sends `session:attach` for the session the host asked for, resuming from the cache.
    fn attach(&mut self, now_ms: u64, effects: &mut Vec<CoreEffect>) {
        let Some(session_id) = self.attached.clone() else {
            return;
        };
        let cursor = self.session.cursor();
        self.request(
            WsRequest::Attach {
                entries_version: cursor.as_ref().map(|cursor| cursor.entries_version.clone()),
                session_id,
                since: cursor.map(|cursor| cursor.since),
            },
            now_ms,
            effects,
        );
    }

    /// Drops what the socket staged; the re-attach brings those entries again from the cursor.
    fn session_lost(&mut self, now_ms: u64) {
        self.session.step(SessionInput::ConnectionLost, now_ms);
    }

    fn request(&mut self, request: WsRequest, now_ms: u64, effects: &mut Vec<CoreEffect>) {
        // Without an open socket the intent waits: `Connect` re-attaches on open.
        if let Ok(queued) = self.ws.request(request, now_ms) {
            effects.push(CoreEffect::SendFrame(queued.frame));
        }
    }
}
