//! Unified async Pie client facade (`PieClient`) and background driver (`PieDriver`).
//!
//! [`PieClient`] is a cheap-to-clone handle used by native GPUI or WASM shells to issue commands,
//! read synchronized state snapshots, and await [`ClientEvent`] notifications. [`PieDriver`] owns
//! [`DriverCore`] together with [`HttpClient`], [`WsTransport`], and [`Clock`], and runs the I/O
//! loop in [`PieDriver::run`] without depending on any specific async runtime.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::future::poll_fn;
use std::pin::Pin;
#[cfg(target_arch = "wasm32")]
use std::rc::Rc as Shared;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::Arc as Shared;
use std::sync::{Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};

use pie_protocol::auth::AuthStatusResponse;
use pie_protocol::ids::{SessionId, WsRequestId};
use pie_protocol::session::{
    SessionCommand, SessionCommandResponse, SessionSnapshot, SessionTranscript,
    SessionTranscriptQuery, SessionUiResponse,
};
use pie_protocol::ws::WsServerMessage;

use crate::cache::CachedTranscript;
use crate::core::catalog::CatalogState;
use crate::core::session::{SessionReadError, TranscriptSyncState};
use crate::core::ws::{ConnectionState, WsConfig};
use crate::core::{CoreEffect, CoreInput, CoreRequest, DriverCore, SessionSnapshotMeta};
use crate::http::{HttpClient, HttpClientBuilder};
use crate::transport::{
    BoxFuture, Clock, HttpTransport, MaybeSend, MaybeSync, WsConnectFuture, WsConnectRequest,
    WsEvent, WsSink, WsStream, WsTransport,
};
use crate::{AuthToken, ClientError, ErrorKind, HostAddr, MonotonicMs};

/// Maximum inner loop iterations per `poll_step` before yielding back to the executor so
/// single-threaded runtimes (such as `wasm32`) are never starved under sustained frame bursts.
const MAX_POLL_STEPS: usize = 64;

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn update_waker(slot: &mut Option<Waker>, waker: &Waker) {
    match slot {
        Some(existing) => existing.clone_from(waker),
        None => *slot = Some(waker.clone()),
    }
}

fn register_waiter(waiters: &mut Vec<Waker>, waker: &Waker) {
    if !waiters.iter().any(|existing| existing.will_wake(waker)) {
        waiters.push(waker.clone());
    }
}

fn tokens_equal(left: Option<&AuthToken>, right: Option<&AuthToken>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(a), Some(b)) => a.expose_secret().as_bytes() == b.expose_secret().as_bytes(),
        _ => false,
    }
}

fn targets_match(
    left_host: &HostAddr,
    left_token: Option<&AuthToken>,
    right_host: Option<&HostAddr>,
    right_token: Option<&AuthToken>,
) -> bool {
    right_host == Some(left_host) && tokens_equal(left_token, right_token)
}

/// High-level event emitted by [`PieDriver`] for shells awaiting [`PieClient::next_event`].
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
    /// A server push message not consumed directly by [`DriverCore`].
    Notification(Box<WsServerMessage>),
    /// A WebSocket handshake failed before the socket opened.
    HandshakeFailed,
    /// A post-handshake auth probe confirmed that the active target requires fresh auth.
    AuthExpired,
}

#[derive(Default)]
struct ReplySlot {
    result: Option<Result<Box<WsServerMessage>, ClientError>>,
    waker: Option<Waker>,
}

impl ReplySlot {
    fn resolve(slot: &Shared<Mutex<Self>>, result: Result<Box<WsServerMessage>, ClientError>) {
        let waker = {
            let mut guard = lock_unpoisoned(slot);
            guard.result = Some(result);
            guard.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

struct ReplyFuture {
    slot: Shared<Mutex<ReplySlot>>,
}

impl Future for ReplyFuture {
    type Output = Result<Box<WsServerMessage>, ClientError>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut guard = lock_unpoisoned(&self.slot);
        if let Some(result) = guard.result.take() {
            guard.waker = None;
            return Poll::Ready(result);
        }
        update_waker(&mut guard.waker, cx.waker());
        Poll::Pending
    }
}

enum ClientCommand {
    Connect,
    Disconnect,
    Attach {
        session_id: SessionId,
        cached: Option<CachedTranscript>,
    },
    Detach,
    Request {
        request: CoreRequest,
        slot: Shared<Mutex<ReplySlot>>,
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

struct ClientShared {
    handle_count: usize,
    closed: bool,
    driver_alive: bool,
    driver_waker: Option<Waker>,
    event_wakers: Vec<Waker>,
    commands: VecDeque<ClientCommand>,
    events: VecDeque<ClientEvent>,
    snapshot: ClientSnapshot,
}

impl ClientShared {
    fn new() -> Self {
        Self {
            handle_count: 1,
            closed: false,
            driver_alive: true,
            driver_waker: None,
            event_wakers: Vec::new(),
            commands: VecDeque::new(),
            events: VecDeque::new(),
            snapshot: ClientSnapshot::default(),
        }
    }
}

/// Builder for a paired [`PieClient`] handle and [`PieDriver`] background loop.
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
    /// Finalizes the paired [`PieClient`] handle and [`PieDriver`] loop.
    #[must_use]
    pub fn build(self) -> (PieClient<H>, PieDriver<H, W, C>) {
        let http = self.http_builder.build();
        PieClient::from_http_client(http, self.ws, self.clock, self.ws_config)
    }
}

/// Unified async Pie client handle shared by native GPUI and WASM shells.
///
/// Cloning a [`PieClient`] shares the same underlying [`HttpClient`], driver command queue, event
/// queue, and state snapshots. Dropping the last [`PieClient`] handle shuts down the paired
/// [`PieDriver`].
pub struct PieClient<H> {
    http: HttpClient<H>,
    shared: Shared<Mutex<ClientShared>>,
}

impl<H> Clone for PieClient<H> {
    fn clone(&self) -> Self {
        lock_unpoisoned(&self.shared).handle_count += 1;
        Self {
            http: self.http.clone(),
            shared: Shared::clone(&self.shared),
        }
    }
}

impl<H> Drop for PieClient<H> {
    fn drop(&mut self) {
        let waker = {
            let mut guard = lock_unpoisoned(&self.shared);
            guard.handle_count = guard.handle_count.saturating_sub(1);
            if guard.handle_count == 0 {
                guard.closed = true;
                guard.driver_waker.take()
            } else {
                None
            }
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

impl<H> fmt::Debug for PieClient<H> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (connection, attached, closed) = {
            let guard = lock_unpoisoned(&self.shared);
            (
                guard.snapshot.connection,
                guard.snapshot.attached.clone(),
                guard.closed,
            )
        };
        f.debug_struct("PieClient")
            .field("http", &self.http)
            .field("connection", &connection)
            .field("attached", &attached)
            .field("closed", &closed)
            .finish_non_exhaustive()
    }
}

impl<H: HttpTransport> PieClient<H> {
    /// Creates a paired [`PieClient`] and [`PieDriver`] with default [`WsConfig`] and no initial
    /// host or token.
    #[must_use]
    pub fn new<W: WsTransport, C: Clock>(
        http_transport: H,
        ws_transport: W,
        clock: C,
    ) -> (Self, PieDriver<H, W, C>) {
        Self::builder(http_transport, ws_transport, clock).build()
    }

    /// Starts configuring a paired [`PieClient`] and [`PieDriver`].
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

    /// Builds a paired [`PieClient`] and [`PieDriver`] reusing an existing [`HttpClient`].
    #[must_use]
    pub fn from_http_client<W: WsTransport, C: Clock>(
        http: HttpClient<H>,
        ws_transport: W,
        clock: C,
        ws_config: WsConfig,
    ) -> (Self, PieDriver<H, W, C>) {
        let shared = Shared::new(Mutex::new(ClientShared::new()));
        let client = Self {
            http: http.clone(),
            shared: Shared::clone(&shared),
        };
        let driver = PieDriver {
            core: DriverCore::new(ws_config),
            http,
            ws: ws_transport,
            clock,
            shared,
            finished: false,
        };
        (client, driver)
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
        let waker = {
            let mut guard = lock_unpoisoned(&self.shared);
            guard.closed = true;
            guard.driver_waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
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
        match *self.send_request(CoreRequest::Create { cwd }).await? {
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
            .send_request(CoreRequest::Command {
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
            .send_request(CoreRequest::UiResponse {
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

    /// Waits for the next [`ClientEvent`], returning `None` once the driver has stopped and all
    /// buffered events have been drained.
    pub async fn next_event(&self) -> Option<ClientEvent> {
        poll_fn(|cx| {
            let mut guard = lock_unpoisoned(&self.shared);
            if let Some(event) = guard.events.pop_front() {
                return Poll::Ready(Some(event));
            }
            if !guard.driver_alive {
                return Poll::Ready(None);
            }
            register_waiter(&mut guard.event_wakers, cx.waker());
            Poll::Pending
        })
        .await
    }

    /// Drains all currently buffered [`ClientEvent`] values without waiting.
    #[must_use]
    pub fn drain_events(&self) -> Vec<ClientEvent> {
        let mut guard = lock_unpoisoned(&self.shared);
        guard.events.drain(..).collect()
    }

    /// Returns the last observed WebSocket connection state.
    #[must_use]
    pub fn connection(&self) -> ConnectionState {
        lock_unpoisoned(&self.shared).snapshot.connection
    }

    /// Returns the currently attached session id, if any.
    #[must_use]
    pub fn attached(&self) -> Option<SessionId> {
        lock_unpoisoned(&self.shared).snapshot.attached.clone()
    }

    /// Returns a snapshot of the workspace session catalog.
    #[must_use]
    pub fn catalog(&self) -> CatalogState {
        lock_unpoisoned(&self.shared).snapshot.catalog.clone()
    }

    /// Returns a snapshot of the attached session's cached transcript, if loaded.
    #[must_use]
    pub fn transcript(&self) -> Option<CachedTranscript> {
        lock_unpoisoned(&self.shared).snapshot.transcript.clone()
    }

    /// Returns the attached session's transcript synchronization state.
    #[must_use]
    pub fn transcript_sync(&self) -> TranscriptSyncState {
        lock_unpoisoned(&self.shared)
            .snapshot
            .transcript_sync
            .clone()
    }

    fn push_command(&self, command: ClientCommand) {
        let waker = {
            let mut guard = lock_unpoisoned(&self.shared);
            if guard.closed || !guard.driver_alive {
                return;
            }
            guard.commands.push_back(command);
            guard.driver_waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    async fn send_request(
        &self,
        request: CoreRequest,
    ) -> Result<Box<WsServerMessage>, ClientError> {
        let slot = Shared::new(Mutex::new(ReplySlot::default()));
        let queued = {
            let mut guard = lock_unpoisoned(&self.shared);
            if guard.closed || !guard.driver_alive {
                None
            } else {
                guard.commands.push_back(ClientCommand::Request {
                    request,
                    slot: Shared::clone(&slot),
                });
                Some(guard.driver_waker.take())
            }
        };
        let Some(waker) = queued else {
            return Err(ClientError::new(ErrorKind::Closed));
        };
        if let Some(waker) = waker {
            waker.wake();
        }
        ReplyFuture { slot }.await
    }
}

/// Background I/O driver paired with a [`PieClient`] handle.
///
/// Spawn [`PieDriver::run`] on your platform executor (such as Tokio, GPUI's background executor,
/// or `wasm-bindgen-futures`) or poll it directly in tests.
pub struct PieDriver<H, W, C> {
    core: DriverCore,
    http: HttpClient<H>,
    ws: W,
    clock: C,
    shared: Shared<Mutex<ClientShared>>,
    finished: bool,
}

impl<H, W, C> fmt::Debug for PieDriver<H, W, C> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PieDriver")
            .field("core", &self.core)
            .field("http", &self.http)
            .field("finished", &self.finished)
            .finish_non_exhaustive()
    }
}

impl<H, W, C> Drop for PieDriver<H, W, C> {
    fn drop(&mut self) {
        if !self.finished {
            mark_driver_stopped(&self.shared);
        }
    }
}

fn mark_driver_stopped(shared: &Shared<Mutex<ClientShared>>) {
    let (pending_slots, event_wakers) = {
        let mut guard = lock_unpoisoned(shared);
        guard.closed = true;
        guard.driver_alive = false;
        guard.driver_waker = None;
        guard.snapshot.connection = ConnectionState::Closed;
        if matches!(
            guard.snapshot.transcript_sync,
            TranscriptSyncState::Fetching(_)
        ) {
            guard.snapshot.transcript_sync = TranscriptSyncState::Synced;
        }
        let mut slots = Vec::new();
        while let Some(command) = guard.commands.pop_front() {
            if let ClientCommand::Request { slot, .. } = command {
                slots.push(slot);
            }
        }
        (slots, std::mem::take(&mut guard.event_wakers))
    };
    for slot in pending_slots {
        ReplySlot::resolve(&slot, Err(ClientError::new(ErrorKind::Closed)));
    }
    for waker in event_wakers {
        waker.wake();
    }
}

impl<H: HttpTransport, W: WsTransport, C: Clock> PieDriver<H, W, C> {
    /// Runs the client I/O loop until [`PieClient::close`] is called or the last [`PieClient`]
    /// handle is dropped.
    pub async fn run(mut self) {
        self.finished = true;
        let mut runtime = DriverRuntime::new(
            &mut self.core,
            &self.http,
            &self.ws,
            &self.clock,
            &self.shared,
        );
        poll_fn(|cx| runtime.poll_step(cx)).await;
    }
}

struct InFlightConnect<'a, S, R> {
    generation: u64,
    host: HostAddr,
    token: Option<AuthToken>,
    future: WsConnectFuture<'a, S, R>,
}

struct ActiveSocket<S, R> {
    generation: u64,
    sink: Option<S>,
    outbound: VecDeque<String>,
    sending: Option<BoxFuture<'static, (S, Result<(), ClientError>)>>,
    receiving: BoxFuture<'static, (R, WsEvent)>,
}

impl<S: WsSink + 'static, R: WsStream + 'static> ActiveSocket<S, R> {
    fn new(generation: u64, sink: S, stream: R) -> Self {
        Self {
            generation,
            sink: Some(sink),
            outbound: VecDeque::new(),
            sending: None,
            receiving: Self::recv_next(stream),
        }
    }

    fn recv_next(mut stream: R) -> BoxFuture<'static, (R, WsEvent)> {
        Box::pin(async move {
            let event = stream.recv().await;
            (stream, event)
        })
    }

    fn enqueue_frame(&mut self, text: String) {
        self.outbound.push_back(text);
        self.start_next_send();
    }

    fn start_next_send(&mut self) {
        if self.sending.is_some() || self.sink.is_none() {
            return;
        }
        if let Some(frame) = self.outbound.pop_front()
            && let Some(mut sink) = self.sink.take()
        {
            self.sending = Some(Box::pin(async move {
                let result = sink.send(frame).await;
                (sink, result)
            }));
        }
    }
}

struct InFlightTranscriptRead<'a> {
    session_id: SessionId,
    generation: u64,
    future: BoxFuture<'a, Result<SessionTranscript, ClientError>>,
}

struct InFlightAuthProbe<'a> {
    host: HostAddr,
    token: Option<AuthToken>,
    future: BoxFuture<'a, Result<AuthStatusResponse, ClientError>>,
}

struct DriverRuntime<'a, H: HttpTransport, W: WsTransport, C: Clock> {
    core: &'a mut DriverCore,
    http: &'a HttpClient<H>,
    ws: &'a W,
    clock: &'a C,
    shared: &'a Shared<Mutex<ClientShared>>,
    pending_requests: BTreeMap<WsRequestId, Shared<Mutex<ReplySlot>>>,
    connecting: Option<InFlightConnect<'a, W::Sink, W::Stream>>,
    last_failed_handshake: Option<(u64, HostAddr, Option<AuthToken>)>,
    socket: Option<ActiveSocket<W::Sink, W::Stream>>,
    closing_sinks: Vec<BoxFuture<'static, ()>>,
    transcript_read: Option<InFlightTranscriptRead<'a>>,
    auth_probe: Option<InFlightAuthProbe<'a>>,
    timer: Option<(MonotonicMs, BoxFuture<'a, ()>)>,
    stopped: bool,
}

impl<H: HttpTransport, W: WsTransport, C: Clock> Drop for DriverRuntime<'_, H, W, C> {
    fn drop(&mut self) {
        self.fail_all_pending();
        if !self.stopped {
            self.stopped = true;
            mark_driver_stopped(self.shared);
        }
    }
}

impl<'a, H: HttpTransport, W: WsTransport, C: Clock> DriverRuntime<'a, H, W, C> {
    fn new(
        core: &'a mut DriverCore,
        http: &'a HttpClient<H>,
        ws: &'a W,
        clock: &'a C,
        shared: &'a Shared<Mutex<ClientShared>>,
    ) -> Self {
        Self {
            core,
            http,
            ws,
            clock,
            shared,
            pending_requests: BTreeMap::new(),
            connecting: None,
            last_failed_handshake: None,
            socket: None,
            closing_sinks: Vec::new(),
            transcript_read: None,
            auth_probe: None,
            timer: None,
            stopped: false,
        }
    }

    fn poll_step(&mut self, cx: &mut Context<'_>) -> Poll<()> {
        for _ in 0..MAX_POLL_STEPS {
            let Some(commands) = self.take_commands_or_register(cx.waker()) else {
                self.shutdown();
                return Poll::Ready(());
            };

            let mut progress = false;
            if !commands.is_empty() {
                progress = true;
                for command in commands {
                    self.handle_command(command);
                }
            }

            if self.poll_closing_sinks(cx) {
                progress = true;
            }
            if self.poll_connecting(cx) {
                progress = true;
            }
            if self.poll_socket(cx) {
                progress = true;
            }
            if self.poll_transcript_read(cx) {
                progress = true;
            }
            if self.poll_auth_probe(cx) {
                progress = true;
            }
            if self.poll_timer(cx) {
                progress = true;
            }

            if !progress {
                if self.has_pending_commands_or_closed() {
                    continue;
                }
                return Poll::Pending;
            }
        }
        cx.waker().wake_by_ref();
        Poll::Pending
    }

    fn take_commands_or_register(&self, waker: &Waker) -> Option<Vec<ClientCommand>> {
        let mut guard = lock_unpoisoned(self.shared);
        if guard.closed {
            return None;
        }
        let commands = guard.commands.drain(..).collect();
        update_waker(&mut guard.driver_waker, waker);
        Some(commands)
    }

    fn has_pending_commands_or_closed(&self) -> bool {
        let guard = lock_unpoisoned(self.shared);
        guard.closed || !guard.commands.is_empty()
    }

    fn handle_command(&mut self, command: ClientCommand) {
        match command {
            ClientCommand::Connect => self.step_core(CoreInput::Connect),
            ClientCommand::Disconnect => {
                self.auth_probe = None;
                self.step_core(CoreInput::Disconnect);
            }
            ClientCommand::Attach { session_id, cached } => {
                self.step_core(CoreInput::Attach { session_id, cached });
            }
            ClientCommand::Detach => self.step_core(CoreInput::Detach),
            ClientCommand::Request { request, slot } => self.handle_caller_request(request, slot),
        }
    }

    fn handle_caller_request(&mut self, request: CoreRequest, slot: Shared<Mutex<ReplySlot>>) {
        let now = self.clock.now().monotonic_ms;
        match self.core.request(request, now) {
            Ok(queued) => {
                self.pending_requests.insert(queued.request_id, slot);
                if let Some(socket) = &mut self.socket {
                    socket.enqueue_frame(queued.frame);
                }
                self.sync_timer();
            }
            Err(error) => ReplySlot::resolve(&slot, Err(error)),
        }
    }

    fn step_core(&mut self, input: CoreInput) {
        let mut queue = VecDeque::from([input]);
        let mut emitted = Vec::new();
        let mut catalog_changed = false;
        let mut transcript_changed = false;

        while let Some(next_input) = queue.pop_front() {
            let clock = self.clock.now();
            let effects = self.core.step(next_input, clock);
            for effect in effects {
                self.apply_effect(
                    effect,
                    &mut queue,
                    &mut emitted,
                    &mut catalog_changed,
                    &mut transcript_changed,
                );
            }
        }

        self.sync_transcript_read();
        self.sync_timer();
        self.publish_state(emitted, catalog_changed, transcript_changed);
    }

    fn apply_effect(
        &mut self,
        effect: CoreEffect,
        follow_up: &mut VecDeque<CoreInput>,
        emitted: &mut Vec<ClientEvent>,
        catalog_changed: &mut bool,
        transcript_changed: &mut bool,
    ) {
        match effect {
            CoreEffect::OpenSocket { generation } => self.start_connect(generation, follow_up),
            CoreEffect::SendFrame(text) => {
                if let Some(socket) = &mut self.socket {
                    socket.enqueue_frame(text);
                }
            }
            CoreEffect::CloseSocket {
                generation,
                code,
                reason,
            } => self.close_socket(generation, code, reason),
            CoreEffect::ReadTranscript {
                session_id,
                generation,
                cursor,
            } => self.start_transcript_read(session_id, generation, cursor),
            CoreEffect::Respond { request_id, result } => {
                if let Some(slot) = self.pending_requests.remove(&request_id) {
                    ReplySlot::resolve(&slot, result);
                }
            }
            CoreEffect::Notification(message) => emitted.push(ClientEvent::Notification(message)),
            CoreEffect::SessionSnapshot(meta) => emitted.push(ClientEvent::SessionSnapshot(meta)),
            CoreEffect::AttachFailed { session_id, error } => {
                emitted.push(ClientEvent::AttachFailed { session_id, error });
            }
            CoreEffect::ConnectionChanged(state) => {
                if matches!(state, ConnectionState::Open | ConnectionState::Closed) {
                    self.auth_probe = None;
                }
                emitted.push(ClientEvent::ConnectionChanged(state));
            }
            CoreEffect::CatalogChanged => {
                *catalog_changed = true;
                emitted.push(ClientEvent::CatalogChanged);
            }
            CoreEffect::TranscriptChanged => {
                *transcript_changed = true;
                emitted.push(ClientEvent::TranscriptChanged);
            }
            CoreEffect::HandshakeFailed { generation } => {
                emitted.push(ClientEvent::HandshakeFailed);
                self.start_auth_probe(generation);
            }
        }
    }

    fn start_connect(&mut self, generation: u64, follow_up: &mut VecDeque<CoreInput>) {
        let (host, token) = self.http.target();
        let Some(host) = host else {
            tracing::warn!(generation, "cannot open WebSocket without an active host");
            follow_up.push_back(CoreInput::Disconnect);
            return;
        };
        let request = WsConnectRequest::new(&host, token.clone());
        self.connecting = Some(InFlightConnect {
            generation,
            host,
            token,
            future: self.ws.connect(request),
        });
    }

    fn close_socket(&mut self, generation: u64, code: u16, reason: &'static str) {
        if self
            .connecting
            .as_ref()
            .is_some_and(|pending| pending.generation == generation)
        {
            self.connecting = None;
        }
        if self
            .socket
            .as_ref()
            .is_some_and(|active| active.generation == generation)
            && let Some(active) = self.socket.take()
        {
            let reason = reason.to_owned();
            if let Some(mut sink) = active.sink {
                self.closing_sinks.push(Box::pin(async move {
                    let _ = sink.close(code, reason).await;
                }));
            } else if let Some(sending) = active.sending {
                self.closing_sinks.push(Box::pin(async move {
                    let (mut sink, result) = sending.await;
                    if result.is_ok() {
                        let _ = sink.close(code, reason).await;
                    }
                }));
            }
        }
    }

    fn start_transcript_read(
        &mut self,
        session_id: SessionId,
        generation: u64,
        cursor: Option<crate::cache::SessionResumeCursor>,
    ) {
        let http = self.http;
        let query = cursor.map(|cursor| SessionTranscriptQuery {
            entries_version: Some(cursor.entries_version),
            since: Some(cursor.since),
        });
        let read_session_id = session_id.clone();
        self.transcript_read = Some(InFlightTranscriptRead {
            session_id,
            generation,
            future: Box::pin(
                async move { http.get_transcript(&read_session_id, query.as_ref()).await },
            ),
        });
    }

    fn start_auth_probe(&mut self, generation: u64) {
        let Some((failed_gen, host, token)) = self.last_failed_handshake.take() else {
            return;
        };
        if failed_gen != generation {
            return;
        }
        let (active_host, active_token) = self.http.target();
        if !targets_match(
            &host,
            token.as_ref(),
            active_host.as_ref(),
            active_token.as_ref(),
        ) {
            return;
        }
        if self.auth_probe.as_ref().is_some_and(|probe| {
            targets_match(
                &probe.host,
                probe.token.as_ref(),
                Some(&host),
                token.as_ref(),
            )
        }) {
            return;
        }
        let http = self.http;
        let probe_host = host.clone();
        let probe_token = token.clone();
        self.auth_probe = Some(InFlightAuthProbe {
            host,
            token,
            future: Box::pin(async move {
                http.auth_status_at(&probe_host, probe_token.as_ref()).await
            }),
        });
    }

    fn poll_closing_sinks(&mut self, cx: &mut Context<'_>) -> bool {
        let mut completed_any = false;
        let mut idx = 0;
        while idx < self.closing_sinks.len() {
            if self.closing_sinks[idx].as_mut().poll(cx).is_ready() {
                drop(self.closing_sinks.swap_remove(idx));
                completed_any = true;
            } else {
                idx += 1;
            }
        }
        completed_any
    }

    fn poll_connecting(&mut self, cx: &mut Context<'_>) -> bool {
        let Some(pending) = &mut self.connecting else {
            return false;
        };
        let Poll::Ready(outcome) = pending.future.as_mut().poll(cx) else {
            return false;
        };
        let Some(pending) = self.connecting.take() else {
            return false;
        };
        let generation = pending.generation;
        match outcome {
            Ok(connection) => {
                self.last_failed_handshake = None;
                self.socket = Some(ActiveSocket::new(
                    generation,
                    connection.sink,
                    connection.stream,
                ));
                self.step_core(CoreInput::SocketOpened { generation });
            }
            Err(error) => {
                tracing::debug!(generation, error = %error, "WebSocket connect failed");
                self.last_failed_handshake = Some((generation, pending.host, pending.token));
                self.step_core(CoreInput::SocketClosed { generation });
            }
        }
        true
    }

    fn poll_socket(&mut self, cx: &mut Context<'_>) -> bool {
        let mut progress = false;

        let send_failed_generation = if let Some(socket) = &mut self.socket {
            socket.start_next_send();
            if let Some(sending) = &mut socket.sending
                && let Poll::Ready((sink, result)) = sending.as_mut().poll(cx)
            {
                socket.sending = None;
                progress = true;
                match result {
                    Ok(()) => {
                        socket.sink = Some(sink);
                        socket.start_next_send();
                        None
                    }
                    Err(error) => {
                        tracing::debug!(
                            generation = socket.generation,
                            error = %error,
                            "WebSocket send failed"
                        );
                        Some(socket.generation)
                    }
                }
            } else {
                None
            }
        } else {
            None
        };

        if let Some(generation) = send_failed_generation {
            self.socket = None;
            self.step_core(CoreInput::SocketClosed { generation });
            return true;
        }

        let recv_event = if let Some(socket) = &mut self.socket
            && let Poll::Ready((stream, event)) = socket.receiving.as_mut().poll(cx)
        {
            progress = true;
            let generation = socket.generation;
            match event {
                WsEvent::Text(text) => {
                    socket.receiving = ActiveSocket::<W::Sink, W::Stream>::recv_next(stream);
                    Some(CoreInput::SocketFrame { generation, text })
                }
                WsEvent::Closed(error) => {
                    if let Some(error) = error {
                        tracing::debug!(generation, error = %error, "WebSocket closed with error");
                    }
                    self.socket = None;
                    Some(CoreInput::SocketClosed { generation })
                }
            }
        } else {
            None
        };

        if let Some(input) = recv_event {
            self.step_core(input);
        }

        progress
    }

    fn poll_transcript_read(&mut self, cx: &mut Context<'_>) -> bool {
        let Some(read) = &mut self.transcript_read else {
            return false;
        };
        let Poll::Ready(outcome) = read.future.as_mut().poll(cx) else {
            return false;
        };
        let session_id = read.session_id.clone();
        let generation = read.generation;
        self.transcript_read = None;
        let result = outcome.map_err(|error| match error.kind() {
            ErrorKind::HttpStatus { status: 409, .. } => SessionReadError::NotAttached,
            _ => SessionReadError::Transport {
                message: error.message().to_owned(),
            },
        });
        self.step_core(CoreInput::TranscriptRead {
            session_id,
            generation,
            result,
        });
        true
    }

    fn poll_auth_probe(&mut self, cx: &mut Context<'_>) -> bool {
        let Some(probe) = &mut self.auth_probe else {
            return false;
        };
        let Poll::Ready(outcome) = probe.future.as_mut().poll(cx) else {
            return false;
        };
        let host = probe.host.clone();
        let token = probe.token.clone();
        self.auth_probe = None;
        if let Ok(status) = outcome
            && status.auth_required
            && !status.authenticated
            && self
                .http
                .notify_unauthorized_if_active(&host, token.as_ref())
        {
            self.publish_state(vec![ClientEvent::AuthExpired], false, false);
        }
        true
    }

    fn poll_timer(&mut self, cx: &mut Context<'_>) -> bool {
        let Some((_, future)) = &mut self.timer else {
            return false;
        };
        if future.as_mut().poll(cx).is_pending() {
            return false;
        }
        self.timer = None;
        self.step_core(CoreInput::Tick);
        true
    }

    fn sync_transcript_read(&mut self) {
        let keep = self.transcript_read.as_ref().is_some_and(|read| {
            self.core.attached() == Some(&read.session_id)
                && matches!(
                    self.core.session().sync(),
                    TranscriptSyncState::Fetching(fetching)
                        if fetching.generation == read.generation
                )
        });
        if !keep {
            self.transcript_read = None;
        }
    }

    fn sync_timer(&mut self) {
        match self.core.next_deadline_ms() {
            Some(deadline) => {
                if self
                    .timer
                    .as_ref()
                    .is_none_or(|(armed, _)| *armed != deadline)
                {
                    self.timer = Some((deadline, self.clock.sleep_until(deadline)));
                }
            }
            None => self.timer = None,
        }
    }

    fn publish_state(
        &self,
        emitted: Vec<ClientEvent>,
        catalog_changed: bool,
        transcript_changed: bool,
    ) {
        let wakers = {
            let mut guard = lock_unpoisoned(self.shared);
            guard.snapshot.connection = self.core.connection();
            if guard.snapshot.attached.as_ref() != self.core.attached() {
                guard.snapshot.attached = self.core.attached().cloned();
            }
            if catalog_changed {
                guard.snapshot.catalog = self.core.catalog().clone();
            }
            if transcript_changed {
                guard.snapshot.transcript = self.core.session().transcript().cloned();
                guard.snapshot.transcript_sync = self.core.session().sync().clone();
            }
            if emitted.is_empty() {
                Vec::new()
            } else {
                guard.events.extend(emitted);
                std::mem::take(&mut guard.event_wakers)
            }
        };
        for waker in wakers {
            waker.wake();
        }
    }

    fn fail_all_pending(&mut self) {
        for slot in std::mem::take(&mut self.pending_requests).into_values() {
            ReplySlot::resolve(&slot, Err(ClientError::new(ErrorKind::Closed)));
        }
    }

    fn shutdown(&mut self) {
        if self.stopped {
            return;
        }
        self.connecting = None;
        self.last_failed_handshake = None;
        self.socket = None;
        self.closing_sinks.clear();
        self.transcript_read = None;
        self.auth_probe = None;
        self.timer = None;
        self.fail_all_pending();
        self.stopped = true;
        mark_driver_stopped(self.shared);
    }
}
