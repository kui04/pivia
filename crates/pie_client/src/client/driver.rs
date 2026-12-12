//! Background I/O driver loop paired with [`super::PieClient`].

use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::future::poll_fn;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use futures_util::StreamExt;
use futures_util::stream::FuturesUnordered;
use parking_lot::Mutex;
use pie_protocol::auth::AuthStatusResponse;
use pie_protocol::ids::{SessionId, WsRequestId};
use pie_protocol::session::{SessionTranscript, SessionTranscriptQuery};

use super::{ClientCommand, ClientEvent, ClientSnapshot, ReplySender};
use crate::engine::session::{SessionReadError, TranscriptSyncState};
use crate::engine::ws::{ConnectionState, WsConfig};
use crate::engine::{Engine, EngineEffect, EngineInput, EngineRequest};
use crate::http::HttpClient;
use crate::transport::{
    BoxFuture, Clock, HttpTransport, WsConnectFuture, WsConnectRequest, WsEvent, WsSink, WsStream,
    WsTransport,
};
use crate::{AuthToken, ClientError, ErrorKind, HostAddr, MonotonicMs};

/// Maximum inner loop iterations per `poll_step` before yielding back to the executor so
/// single-threaded runtimes (such as `wasm32`) are never starved under sustained frame bursts.
const MAX_POLL_STEPS: usize = 64;

fn targets_match(
    left_host: &HostAddr,
    left_token: Option<&AuthToken>,
    right_host: Option<&HostAddr>,
    right_token: Option<&AuthToken>,
) -> bool {
    right_host == Some(left_host) && AuthToken::opt_secret_eq(left_token, right_token)
}

fn mark_snapshot_closed(snapshot: &Arc<Mutex<ClientSnapshot>>) {
    let mut guard = snapshot.lock();
    guard.connection = ConnectionState::Closed;
    if matches!(guard.transcript_sync, TranscriptSyncState::Fetching(_)) {
        guard.transcript_sync = TranscriptSyncState::Synced;
    }
}

/// Background I/O driver paired with a [`super::PieClient`] handle.
///
/// Spawn [`PieDriver::run`] on your platform executor (such as Tokio, GPUI's foreground executor,
/// or `wasm-bindgen-futures`) or poll it directly in tests.
pub struct PieDriver<H, W, C> {
    engine: Engine,
    http: HttpClient<H>,
    ws: W,
    clock: C,
    commands: Pin<Box<async_channel::Receiver<ClientCommand>>>,
    events: async_channel::Sender<ClientEvent>,
    snapshot: Arc<Mutex<ClientSnapshot>>,
    finished: bool,
}

impl<H, W, C> fmt::Debug for PieDriver<H, W, C> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PieDriver")
            .field("engine", &self.engine)
            .field("http", &self.http)
            .field("finished", &self.finished)
            .finish_non_exhaustive()
    }
}

impl<H, W, C> Drop for PieDriver<H, W, C> {
    fn drop(&mut self) {
        if !self.finished {
            mark_snapshot_closed(&self.snapshot);
        }
    }
}

impl<H, W, C> PieDriver<H, W, C> {
    pub(super) fn new(
        http: HttpClient<H>,
        ws: W,
        clock: C,
        ws_config: WsConfig,
        commands: async_channel::Receiver<ClientCommand>,
        events: async_channel::Sender<ClientEvent>,
        snapshot: Arc<Mutex<ClientSnapshot>>,
    ) -> Self {
        Self {
            engine: Engine::new(ws_config),
            http,
            ws,
            clock,
            commands: Box::pin(commands),
            events,
            snapshot,
            finished: false,
        }
    }
}

impl<H: HttpTransport, W: WsTransport, C: Clock> PieDriver<H, W, C> {
    /// Runs the client I/O loop until [`super::PieClient::close`] is called or the last handle is
    /// dropped.
    pub async fn run(mut self) {
        self.finished = true;
        let mut runtime = DriverRuntime::new(
            &mut self.engine,
            &self.http,
            &self.ws,
            &self.clock,
            &mut self.commands,
            &self.events,
            &self.snapshot,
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
    engine: &'a mut Engine,
    http: &'a HttpClient<H>,
    ws: &'a W,
    clock: &'a C,
    commands: &'a mut Pin<Box<async_channel::Receiver<ClientCommand>>>,
    events: &'a async_channel::Sender<ClientEvent>,
    snapshot: &'a Arc<Mutex<ClientSnapshot>>,
    pending_requests: BTreeMap<WsRequestId, ReplySender>,
    connecting: Option<InFlightConnect<'a, W::Sink, W::Stream>>,
    last_failed_handshake: Option<(u64, HostAddr, Option<AuthToken>)>,
    socket: Option<ActiveSocket<W::Sink, W::Stream>>,
    closing_sinks: FuturesUnordered<BoxFuture<'static, ()>>,
    transcript_read: Option<InFlightTranscriptRead<'a>>,
    auth_probe: Option<InFlightAuthProbe<'a>>,
    timer: Option<(MonotonicMs, BoxFuture<'a, ()>)>,
    stopped: bool,
}

impl<H: HttpTransport, W: WsTransport, C: Clock> Drop for DriverRuntime<'_, H, W, C> {
    fn drop(&mut self) {
        if !self.stopped {
            self.shutdown();
        }
    }
}

impl<'a, H: HttpTransport, W: WsTransport, C: Clock> DriverRuntime<'a, H, W, C> {
    fn new(
        engine: &'a mut Engine,
        http: &'a HttpClient<H>,
        ws: &'a W,
        clock: &'a C,
        commands: &'a mut Pin<Box<async_channel::Receiver<ClientCommand>>>,
        events: &'a async_channel::Sender<ClientEvent>,
        snapshot: &'a Arc<Mutex<ClientSnapshot>>,
    ) -> Self {
        Self {
            engine,
            http,
            ws,
            clock,
            commands,
            events,
            snapshot,
            pending_requests: BTreeMap::new(),
            connecting: None,
            last_failed_handshake: None,
            socket: None,
            closing_sinks: FuturesUnordered::new(),
            transcript_read: None,
            auth_probe: None,
            timer: None,
            stopped: false,
        }
    }

    fn poll_step(&mut self, cx: &mut Context<'_>) -> Poll<()> {
        for _ in 0..MAX_POLL_STEPS {
            if self.commands.is_closed() {
                self.shutdown();
                return Poll::Ready(());
            }

            let mut progress = false;
            while let Poll::Ready(maybe_command) = self.commands.poll_next_unpin(cx) {
                let Some(command) = maybe_command else {
                    self.shutdown();
                    return Poll::Ready(());
                };
                progress = true;
                self.handle_command(command);
                if self.commands.is_closed() {
                    self.shutdown();
                    return Poll::Ready(());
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
                if self.commands.is_closed() || !self.commands.is_empty() {
                    continue;
                }
                return Poll::Pending;
            }
        }
        cx.waker().wake_by_ref();
        Poll::Pending
    }

    fn handle_command(&mut self, command: ClientCommand) {
        match command {
            ClientCommand::Connect => self.step_engine(EngineInput::Connect),
            ClientCommand::Disconnect => {
                self.auth_probe = None;
                self.step_engine(EngineInput::Disconnect);
            }
            ClientCommand::Attach { session_id, cached } => {
                self.step_engine(EngineInput::Attach { session_id, cached });
            }
            ClientCommand::Detach => self.step_engine(EngineInput::Detach),
            ClientCommand::Request { request, reply } => self.handle_caller_request(request, reply),
        }
    }

    fn handle_caller_request(&mut self, request: EngineRequest, reply: ReplySender) {
        let now = self.clock.now().monotonic_ms;
        match self.engine.request(request, now) {
            Ok(queued) => {
                self.pending_requests.insert(queued.request_id, reply);
                if let Some(socket) = &mut self.socket {
                    socket.enqueue_frame(queued.frame);
                }
                self.sync_timer();
            }
            Err(error) => {
                let _ = reply.send(Err(error));
            }
        }
    }

    fn step_engine(&mut self, input: EngineInput) {
        let mut queue = VecDeque::from([input]);
        let mut emitted = Vec::new();
        let mut catalog_changed = false;
        let mut transcript_changed = false;

        while let Some(next_input) = queue.pop_front() {
            let clock = self.clock.now();
            let effects = self.engine.step(next_input, clock);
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
        effect: EngineEffect,
        follow_up: &mut VecDeque<EngineInput>,
        emitted: &mut Vec<ClientEvent>,
        catalog_changed: &mut bool,
        transcript_changed: &mut bool,
    ) {
        match effect {
            EngineEffect::OpenSocket { generation } => self.start_connect(generation, follow_up),
            EngineEffect::SendFrame(text) => {
                if let Some(socket) = &mut self.socket {
                    socket.enqueue_frame(text);
                }
            }
            EngineEffect::CloseSocket {
                generation,
                code,
                reason,
            } => self.close_socket(generation, code, reason),
            EngineEffect::ReadTranscript {
                session_id,
                generation,
                cursor,
            } => self.start_transcript_read(session_id, generation, cursor),
            EngineEffect::Respond { request_id, result } => {
                if let Some(reply) = self.pending_requests.remove(&request_id) {
                    // FIXME(race): this reply wakes the caller before `publish_state` copies the
                    // engine state into the shared snapshot. A caller on another thread can then
                    // read stale state, for example `None` from `attached()` after
                    // `session:created`. Send the reply after `publish_state` runs?
                    let _ = reply.send(result);
                }
            }
            EngineEffect::Notification(message) => emitted.push(ClientEvent::Notification(message)),
            EngineEffect::SessionSnapshot(meta) => emitted.push(ClientEvent::SessionSnapshot(meta)),
            EngineEffect::AttachFailed { session_id, error } => {
                emitted.push(ClientEvent::AttachFailed { session_id, error });
            }
            EngineEffect::ConnectionChanged(state) => {
                if matches!(state, ConnectionState::Open | ConnectionState::Closed) {
                    self.auth_probe = None;
                }
                emitted.push(ClientEvent::ConnectionChanged(state));
            }
            EngineEffect::CatalogChanged => {
                *catalog_changed = true;
                emitted.push(ClientEvent::CatalogChanged);
            }
            EngineEffect::TranscriptChanged => {
                *transcript_changed = true;
                emitted.push(ClientEvent::TranscriptChanged);
            }
            EngineEffect::HandshakeFailed { generation } => {
                emitted.push(ClientEvent::HandshakeFailed);
                self.start_auth_probe(generation);
            }
        }
    }

    fn start_connect(&mut self, generation: u64, follow_up: &mut VecDeque<EngineInput>) {
        let (host, token) = self.http.target();
        let Some(host) = host else {
            tracing::warn!(generation, "cannot open WebSocket without an active host");
            follow_up.push_back(EngineInput::Disconnect);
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
        while let Poll::Ready(Some(())) = self.closing_sinks.poll_next_unpin(cx) {
            completed_any = true;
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
                self.step_engine(EngineInput::SocketOpened { generation });
            }
            Err(error) => {
                tracing::debug!(generation, error = %error, "WebSocket connect failed");
                self.last_failed_handshake = Some((generation, pending.host, pending.token));
                self.step_engine(EngineInput::SocketClosed { generation });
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
            self.step_engine(EngineInput::SocketClosed { generation });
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
                    Some(EngineInput::SocketFrame { generation, text })
                }
                WsEvent::Closed(error) => {
                    if let Some(error) = error {
                        tracing::debug!(generation, error = %error, "WebSocket closed with error");
                    }
                    self.socket = None;
                    Some(EngineInput::SocketClosed { generation })
                }
            }
        } else {
            None
        };

        if let Some(input) = recv_event {
            self.step_engine(input);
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
        self.step_engine(EngineInput::TranscriptRead {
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
        self.step_engine(EngineInput::Tick);
        true
    }

    fn sync_transcript_read(&mut self) {
        let keep = self.transcript_read.as_ref().is_some_and(|read| {
            self.engine.attached() == Some(&read.session_id)
                && matches!(
                    self.engine.session().sync(),
                    TranscriptSyncState::Fetching(fetching)
                        if fetching.generation == read.generation
                )
        });
        if !keep {
            self.transcript_read = None;
        }
    }

    fn sync_timer(&mut self) {
        match self.engine.next_deadline_ms() {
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
        {
            let mut guard = self.snapshot.lock();
            guard.connection = self.engine.connection();
            if guard.attached.as_ref() != self.engine.attached() {
                guard.attached = self.engine.attached().cloned();
            }
            if catalog_changed {
                guard.catalog = self.engine.catalog().clone();
            }
            if transcript_changed {
                guard.transcript = self.engine.session().transcript().cloned();
                guard.transcript_sync = self.engine.session().sync().clone();
            }
        }
        for event in emitted {
            let _ = self.events.try_send(event);
        }
    }

    fn fail_all_pending(&mut self) {
        for reply in std::mem::take(&mut self.pending_requests).into_values() {
            let _ = reply.send(Err(ClientError::new(ErrorKind::Closed)));
        }
        while let Ok(command) = self.commands.try_recv() {
            if let ClientCommand::Request { reply, .. } = command {
                let _ = reply.send(Err(ClientError::new(ErrorKind::Closed)));
            }
        }
    }

    fn shutdown(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        let _ = self.commands.close();
        let _ = self.events.close();
        self.connecting = None;
        self.last_failed_handshake = None;
        self.socket = None;
        self.closing_sinks.clear();
        self.transcript_read = None;
        self.auth_probe = None;
        self.timer = None;
        self.fail_all_pending();
        mark_snapshot_closed(self.snapshot);
    }
}
