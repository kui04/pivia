//! Unified async Pie client facade (`PieClient`), event stream (`ClientEvents`), and driver
//! (`PieDriver`).
//!
//! [`PieClient`] is a cheap-to-clone command handle used by native GPUI or WASM shells to issue
//! commands and read synchronized state snapshots. [`ClientEvents`] is the single-consumer stream
//! of [`ClientEvent`] notifications. [`PieDriver`] owns [`crate::engine::Engine`] together with
//! [`HttpClient`], [`crate::transport::WsTransport`], and [`crate::transport::Clock`], and runs
//! the I/O loop in [`PieDriver::run`] without depending on any specific async runtime.

mod driver;

use std::fmt;
use std::sync::Arc;

#[doc(inline)]
pub use driver::PieDriver;
use futures_channel::oneshot;
use parking_lot::Mutex;
use pie_protocol::ids::SessionId;
use pie_protocol::session::{
    SessionCommand, SessionCommandResponse, SessionSnapshot, SessionUiResponse,
};
use pie_protocol::ws::WsServerMessage;

use crate::cache::CachedTranscript;
use crate::engine::catalog::CatalogState;
use crate::engine::session::TranscriptSyncState;
use crate::engine::ws::{ConnectionState, WsConfig};
use crate::engine::{EngineRequest, SessionSnapshotMeta};
use crate::http::{HttpClient, HttpClientBuilder};
use crate::transport::{Clock, HttpTransport, MaybeSend, MaybeSync, WsTransport};
use crate::{AuthToken, ClientError, ErrorKind, HostAddr};

/// High-level event emitted by [`PieDriver`] for the owner of [`ClientEvents`].
#[derive(Clone, Debug, PartialEq)]
pub enum ClientEvent {
    /// The WebSocket connection state changed.
    ConnectionChanged(ConnectionState),
    /// The workspace session catalog changed; inspect [`PieClient::catalog`].
    CatalogChanged,
    /// The attached session's transcript or sync state changed; inspect [`PieClient::transcript`]
    /// and [`PieClient::transcript_sync`].
    TranscriptChanged,
    /// Non-transcript metadata snapshot arrived for the attached session.
    SessionSnapshot(Box<SessionSnapshotMeta>),
    /// An automatic `session:attach` failed and needs shell attention.
    AttachFailed {
        /// Session that failed to attach.
        session_id: SessionId,
        /// Server or transport failure.
        error: ClientError,
    },
    /// A server push message not consumed directly by [`crate::engine::Engine`].
    Notification(Box<WsServerMessage>),
    /// A WebSocket handshake failed before the socket opened.
    HandshakeFailed,
    /// A post-handshake auth probe confirmed that the active target requires fresh auth.
    AuthExpired,
}

/// Single-consumer stream of [`ClientEvent`] values emitted by [`PieDriver`].
///
/// Intentionally not [`Clone`], so a GPUI shell owns one foreground ingestion loop and avoids
/// competing consumers stealing events.
#[derive(Debug)]
pub struct ClientEvents {
    rx: async_channel::Receiver<ClientEvent>,
}

impl ClientEvents {
    /// Waits for the next [`ClientEvent`], returning `None` once the driver has stopped and all
    /// buffered events have been drained.
    pub async fn next(&mut self) -> Option<ClientEvent> {
        self.rx.recv().await.ok()
    }

    /// Returns the next buffered [`ClientEvent`] without waiting, if any.
    #[must_use]
    pub fn try_next(&mut self) -> Option<ClientEvent> {
        self.rx.try_recv().ok()
    }

    /// Drains all currently buffered [`ClientEvent`] values without waiting.
    #[must_use]
    pub fn drain(&mut self) -> Vec<ClientEvent> {
        let mut events = Vec::new();
        while let Ok(event) = self.rx.try_recv() {
            events.push(event);
        }
        events
    }
}

type ReplySender = oneshot::Sender<Result<Box<WsServerMessage>, ClientError>>;

enum ClientCommand {
    Connect,
    Disconnect,
    Attach {
        session_id: SessionId,
        cached: Option<CachedTranscript>,
    },
    Detach,
    Request {
        request: EngineRequest,
        reply: ReplySender,
    },
}

struct ClientSnapshot {
    connection: ConnectionState,
    attached: Option<SessionId>,
    catalog: CatalogState,
    transcript: Option<CachedTranscript>,
    transcript_sync: TranscriptSyncState,
}

impl Default for ClientSnapshot {
    fn default() -> Self {
        Self {
            connection: ConnectionState::Closed,
            attached: None,
            catalog: CatalogState::default(),
            transcript: None,
            transcript_sync: TranscriptSyncState::Synced,
        }
    }
}

/// Builder for a paired [`PieClient`], [`ClientEvents`], and [`PieDriver`].
pub struct PieClientBuilder<H, W, C> {
    http_builder: HttpClientBuilder<H>,
    ws: W,
    clock: C,
    ws_config: WsConfig,
}

impl<H, W, C> fmt::Debug for PieClientBuilder<H, W, C> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PieClientBuilder")
            .field("http", &self.http_builder)
            .field("ws_config", &self.ws_config)
            .finish_non_exhaustive()
    }
}

impl<H, W, C> PieClientBuilder<H, W, C> {
    /// Sets the initial active server host.
    #[must_use]
    pub fn host(mut self, host: impl Into<Option<HostAddr>>) -> Self {
        self.http_builder = self.http_builder.host(host);
        self
    }

    /// Sets the initial active bearer token.
    #[must_use]
    pub fn token(mut self, token: impl Into<Option<AuthToken>>) -> Self {
        self.http_builder = self.http_builder.token(token);
        self
    }

    /// Sets the WebSocket heartbeat, timeout, and reconnect configuration.
    #[must_use]
    pub const fn ws_config(mut self, ws_config: WsConfig) -> Self {
        self.ws_config = ws_config;
        self
    }

    /// Registers a hook invoked when a protected HTTP call returns `401` or a post-handshake auth
    /// probe detects expired auth for the current `(host, token)` target.
    #[must_use]
    pub fn on_unauthorized<F>(mut self, hook: F) -> Self
    where
        F: Fn() + MaybeSend + MaybeSync + 'static,
    {
        self.http_builder = self.http_builder.on_unauthorized(hook);
        self
    }
}

impl<H: HttpTransport, W: WsTransport, C: Clock> PieClientBuilder<H, W, C> {
    /// Finalizes the paired [`PieClient`] handle, [`ClientEvents`] stream, and [`PieDriver`] loop.
    #[must_use]
    pub fn build(self) -> (PieClient<H>, ClientEvents, PieDriver<H, W, C>) {
        let http = self.http_builder.build();
        PieClient::from_http_client(http, self.ws, self.clock, self.ws_config)
    }
}

/// Unified async Pie client handle shared by native GPUI and WASM shells.
///
/// Cloning a [`PieClient`] shares the same underlying [`HttpClient`], driver command channel, and
/// state snapshots. Dropping the last [`PieClient`] handle closes the command channel and shuts
/// down the paired [`PieDriver`].
pub struct PieClient<H> {
    http: HttpClient<H>,
    commands: async_channel::Sender<ClientCommand>,
    snapshot: Arc<Mutex<ClientSnapshot>>,
}

impl<H> Clone for PieClient<H> {
    fn clone(&self) -> Self {
        Self {
            http: self.http.clone(),
            commands: self.commands.clone(),
            snapshot: Arc::clone(&self.snapshot),
        }
    }
}

impl<H> fmt::Debug for PieClient<H> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (connection, attached) = {
            let guard = self.snapshot.lock();
            (guard.connection, guard.attached.clone())
        };
        f.debug_struct("PieClient")
            .field("http", &self.http)
            .field("connection", &connection)
            .field("attached", &attached)
            .field("closed", &self.commands.is_closed())
            .finish_non_exhaustive()
    }
}

impl<H: HttpTransport> PieClient<H> {
    /// Creates a paired [`PieClient`], [`ClientEvents`], and [`PieDriver`] with default
    /// [`WsConfig`] and no initial host or token.
    #[must_use]
    pub fn new<W: WsTransport, C: Clock>(
        http_transport: H,
        ws_transport: W,
        clock: C,
    ) -> (Self, ClientEvents, PieDriver<H, W, C>) {
        Self::builder(http_transport, ws_transport, clock).build()
    }

    /// Starts configuring a paired [`PieClient`], [`ClientEvents`], and [`PieDriver`].
    #[must_use]
    pub fn builder<W: WsTransport, C: Clock>(
        http_transport: H,
        ws_transport: W,
        clock: C,
    ) -> PieClientBuilder<H, W, C> {
        PieClientBuilder {
            http_builder: HttpClient::builder(http_transport),
            ws: ws_transport,
            clock,
            ws_config: WsConfig::default(),
        }
    }

    /// Builds a paired [`PieClient`], [`ClientEvents`], and [`PieDriver`] reusing an existing
    /// [`HttpClient`].
    #[must_use]
    pub fn from_http_client<W: WsTransport, C: Clock>(
        http: HttpClient<H>,
        ws_transport: W,
        clock: C,
        ws_config: WsConfig,
    ) -> (Self, ClientEvents, PieDriver<H, W, C>) {
        let (cmd_tx, cmd_rx) = async_channel::unbounded();
        let (event_tx, event_rx) = async_channel::unbounded();
        let snapshot = Arc::new(Mutex::new(ClientSnapshot::default()));
        let client = Self {
            http: http.clone(),
            commands: cmd_tx,
            snapshot: Arc::clone(&snapshot),
        };
        let events = ClientEvents { rx: event_rx };
        let driver = PieDriver::new(
            http,
            ws_transport,
            clock,
            ws_config,
            cmd_rx,
            event_tx,
            snapshot,
        );
        (client, events, driver)
    }
}

impl<H> PieClient<H> {
    /// Returns a reference to the shared [`HttpClient`] for connectionless HTTP endpoints.
    #[must_use]
    pub const fn http(&self) -> &HttpClient<H> {
        &self.http
    }

    /// Returns the currently configured active host, if any.
    #[must_use]
    pub fn host(&self) -> Option<HostAddr> {
        self.http.host()
    }

    /// Updates or clears the active host for subsequent HTTP requests and WebSocket handshakes.
    pub fn set_host(&self, host: Option<HostAddr>) {
        self.http.set_host(host);
    }

    /// Returns the currently configured active bearer token, if any.
    #[must_use]
    pub fn token(&self) -> Option<AuthToken> {
        self.http.token()
    }

    /// Rotates or clears the active bearer token for subsequent HTTP requests and WebSocket
    /// handshakes.
    pub fn set_token(&self, token: Option<AuthToken>) {
        self.http.set_token(token);
    }

    /// Atomically snapshots both the active host and active bearer token.
    #[must_use]
    pub fn target(&self) -> (Option<HostAddr>, Option<AuthToken>) {
        self.http.target()
    }

    /// Atomically replaces both the active host and active bearer token.
    pub fn set_target(&self, host: Option<HostAddr>, token: Option<AuthToken>) {
        self.http.set_target(host, token);
    }

    /// Requests that the driver open and maintain a `/ws` connection.
    pub fn connect(&self) {
        self.push_command(ClientCommand::Connect);
    }

    /// Requests an intentional disconnect; no reconnect runs until the next [`Self::connect`].
    pub fn disconnect(&self) {
        self.push_command(ClientCommand::Disconnect);
    }

    /// Requests that the socket attach to `session_id`, optionally seeded from `cached`.
    pub fn attach_session(&self, session_id: SessionId, cached: Option<CachedTranscript>) {
        self.push_command(ClientCommand::Attach { session_id, cached });
    }

    /// Requests that the socket detach from the currently attached session.
    pub fn detach_session(&self) {
        self.push_command(ClientCommand::Detach);
    }

    /// Shuts down the client and terminates the paired [`PieDriver`].
    pub fn close(&self) {
        let _ = self.commands.close();
    }

    /// Creates a new session in `cwd` and attaches the socket to it.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Closed`], [`ErrorKind::NotConnected`], [`ErrorKind::Disconnected`],
    /// [`ErrorKind::Timeout`], [`ErrorKind::WsError`], or [`ErrorKind::Protocol`].
    pub async fn create_session(
        &self,
        cwd: impl Into<String>,
    ) -> Result<SessionSnapshot, ClientError> {
        let cwd = cwd.into();
        match *self.send_request(EngineRequest::Create { cwd }).await? {
            WsServerMessage::SessionCreated { snapshot, .. } => Ok(*snapshot),
            _ => Err(ClientError::with_message(
                ErrorKind::Protocol,
                "Expected session:created response.",
            )),
        }
    }

    /// Runs `command` on the attached `session_id`.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Closed`], [`ErrorKind::NotConnected`], [`ErrorKind::Disconnected`],
    /// [`ErrorKind::Timeout`], [`ErrorKind::WsError`], or [`ErrorKind::Protocol`].
    pub async fn send_session_command(
        &self,
        session_id: SessionId,
        command: SessionCommand,
    ) -> Result<SessionCommandResponse, ClientError> {
        match *self
            .send_request(EngineRequest::Command {
                command,
                session_id,
            })
            .await?
        {
            WsServerMessage::SessionCommandResult { result, .. } => Ok(result),
            _ => Err(ClientError::with_message(
                ErrorKind::Protocol,
                "Expected session:command-result response.",
            )),
        }
    }

    /// Answers an extension UI dialog on `session_id`.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Closed`], [`ErrorKind::NotConnected`], [`ErrorKind::Disconnected`],
    /// [`ErrorKind::Timeout`], [`ErrorKind::WsError`], or [`ErrorKind::Protocol`].
    pub async fn send_session_ui_response(
        &self,
        session_id: SessionId,
        response: SessionUiResponse,
    ) -> Result<(), ClientError> {
        match *self
            .send_request(EngineRequest::UiResponse {
                response,
                session_id,
            })
            .await?
        {
            WsServerMessage::SessionUiResponseResult { .. } => Ok(()),
            _ => Err(ClientError::with_message(
                ErrorKind::Protocol,
                "Expected session:ui-response-result response.",
            )),
        }
    }

    /// Returns the last observed WebSocket connection state.
    #[must_use]
    pub fn connection(&self) -> ConnectionState {
        self.snapshot.lock().connection
    }

    /// Returns the currently attached session id, if any.
    #[must_use]
    pub fn attached(&self) -> Option<SessionId> {
        self.snapshot.lock().attached.clone()
    }

    /// Returns a snapshot of the workspace session catalog.
    #[must_use]
    pub fn catalog(&self) -> CatalogState {
        self.snapshot.lock().catalog.clone()
    }

    /// Returns a snapshot of the attached session's cached transcript, if loaded.
    #[must_use]
    pub fn transcript(&self) -> Option<CachedTranscript> {
        self.snapshot.lock().transcript.clone()
    }

    /// Returns the attached session's transcript synchronization state.
    #[must_use]
    pub fn transcript_sync(&self) -> TranscriptSyncState {
        self.snapshot.lock().transcript_sync.clone()
    }

    fn push_command(&self, command: ClientCommand) {
        let _ = self.commands.try_send(command);
    }

    async fn send_request(
        &self,
        request: EngineRequest,
    ) -> Result<Box<WsServerMessage>, ClientError> {
        let (reply, rx) = oneshot::channel();
        if self
            .commands
            .try_send(ClientCommand::Request { request, reply })
            .is_err()
        {
            return Err(ClientError::new(ErrorKind::Closed));
        }
        rx.await
            .unwrap_or_else(|_| Err(ClientError::new(ErrorKind::Closed)))
    }
}
