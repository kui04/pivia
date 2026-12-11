//! Deterministic in-memory fakes for [`HttpTransport`], [`WsTransport`], and [`Clock`].
//!
//! Intended for unit and integration tests of `HttpClient`, `PieClient`, and downstream shells
//! without opening real sockets or sleeping on wall-clock timers.

use std::collections::VecDeque;
use std::fmt;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};

use crate::http::{HttpRequest, HttpResponse};
use crate::transport::{
    BoxFuture, Clock, HttpTransport, WsConnectFuture, WsConnectRequest, WsConnection, WsEvent,
    WsSink, WsStream, WsTransport,
};
use crate::{ClientError, CoreClock, EpochMs, ErrorKind, MonotonicMs};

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

/// In-memory [`HttpTransport`] that records outgoing requests and replays scripted or deferred
/// responses.
#[derive(Clone, Debug, Default)]
pub struct FakeHttpTransport {
    state: Arc<Mutex<FakeHttpState>>,
}

#[derive(Debug, Default)]
struct FakeHttpState {
    requests: Vec<HttpRequest>,
    responses: VecDeque<PlannedHttpResponse>,
}

#[derive(Debug)]
enum PlannedHttpResponse {
    Immediate(Result<HttpResponse, ClientError>),
    Pending(Arc<Mutex<PendingHttpState>>),
}

struct PendingHttpState {
    request: Option<HttpRequest>,
    result: Option<Result<HttpResponse, ClientError>>,
    waker: Option<Waker>,
    cancelled: bool,
}

impl fmt::Debug for PendingHttpState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PendingHttpState")
            .field("request", &self.request)
            .field("has_result", &self.result.is_some())
            .field("cancelled", &self.cancelled)
            .finish_non_exhaustive()
    }
}

/// Handle for manually completing or inspecting a deferred [`FakeHttpTransport::send`] call.
#[derive(Clone, Debug)]
pub struct FakeHttpResponder {
    state: Arc<Mutex<PendingHttpState>>,
}

impl FakeHttpResponder {
    /// Returns the [`HttpRequest`] once the caller has polled the corresponding future.
    #[must_use]
    pub fn request(&self) -> Option<HttpRequest> {
        lock_unpoisoned(&self.state).request.clone()
    }

    /// Returns `true` if the caller dropped the in-flight future before it resolved.
    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        lock_unpoisoned(&self.state).cancelled
    }

    /// Completes the deferred HTTP request and wakes any waiting task.
    pub fn respond(&self, result: Result<HttpResponse, ClientError>) {
        let waker = {
            let mut state = lock_unpoisoned(&self.state);
            state.result = Some(result);
            state.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

struct PendingHttpFuture {
    state: Arc<Mutex<PendingHttpState>>,
    completed: bool,
}

impl Future for PendingHttpFuture {
    type Output = Result<HttpResponse, ClientError>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let this = self.get_mut();
        let mut state = lock_unpoisoned(&this.state);
        if let Some(result) = state.result.take() {
            this.completed = true;
            state.waker = None;
            return Poll::Ready(result);
        }
        update_waker(&mut state.waker, cx.waker());
        Poll::Pending
    }
}

impl Drop for PendingHttpFuture {
    fn drop(&mut self) {
        if !self.completed {
            let mut state = lock_unpoisoned(&self.state);
            state.cancelled = true;
            state.waker = None;
        }
    }
}

impl FakeHttpTransport {
    /// Creates an empty fake HTTP transport with no queued responses.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Enqueues the next response or transport error returned by [`HttpTransport::send`].
    pub fn push_response(&self, response: Result<HttpResponse, ClientError>) {
        lock_unpoisoned(&self.state)
            .responses
            .push_back(PlannedHttpResponse::Immediate(response));
    }

    /// Enqueues a successful [`HttpResponse`].
    pub fn push_ok(&self, response: HttpResponse) {
        self.push_response(Ok(response));
    }

    /// Enqueues a [`ClientError`] transport failure.
    pub fn push_error(&self, error: ClientError) {
        self.push_response(Err(error));
    }

    /// Enqueues a deferred response that stays `Pending` until [`FakeHttpResponder::respond`] is
    /// called.
    #[must_use]
    pub fn push_pending_response(&self) -> FakeHttpResponder {
        let pending = Arc::new(Mutex::new(PendingHttpState {
            request: None,
            result: None,
            waker: None,
            cancelled: false,
        }));
        lock_unpoisoned(&self.state)
            .responses
            .push_back(PlannedHttpResponse::Pending(Arc::clone(&pending)));
        FakeHttpResponder { state: pending }
    }

    /// Returns a snapshot of all recorded requests so far.
    #[must_use]
    pub fn requests(&self) -> Vec<HttpRequest> {
        lock_unpoisoned(&self.state).requests.clone()
    }

    /// Drains and returns all recorded requests.
    #[must_use]
    pub fn take_requests(&self) -> Vec<HttpRequest> {
        std::mem::take(&mut lock_unpoisoned(&self.state).requests)
    }
}

impl HttpTransport for FakeHttpTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let planned = {
                let mut guard = lock_unpoisoned(&state);
                guard.requests.push(request.clone());
                guard.responses.pop_front()
            };
            match planned {
                Some(PlannedHttpResponse::Immediate(result)) => result,
                Some(PlannedHttpResponse::Pending(pending)) => {
                    lock_unpoisoned(&pending).request = Some(request);
                    PendingHttpFuture {
                        state: pending,
                        completed: false,
                    }
                    .await
                }
                None => Err(ClientError::with_message(
                    ErrorKind::Transport,
                    "no fake HTTP response queued",
                )),
            }
        })
    }
}

/// In-memory [`WsTransport`] that scripts handshake outcomes and exposes handles to open sockets.
#[derive(Clone, Debug, Default)]
pub struct FakeWsTransport {
    state: Arc<Mutex<FakeWsTransportState>>,
}

#[derive(Debug, Default)]
struct FakeWsTransportState {
    planned: VecDeque<PlannedConnect>,
    connections: Vec<FakeWsHandle>,
    connect_requests: Vec<WsConnectRequest>,
}

#[derive(Debug)]
enum PlannedConnect {
    Ok(FakeWsHandle),
    Err(ClientError),
    Pending(Arc<Mutex<PendingConnectState>>),
}

struct PendingConnectState {
    transport: Arc<Mutex<FakeWsTransportState>>,
    request: Option<WsConnectRequest>,
    outcome: Option<Result<FakeWsHandle, ClientError>>,
    waker: Option<Waker>,
    cancelled: bool,
}

impl fmt::Debug for PendingConnectState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PendingConnectState")
            .field("request", &self.request)
            .field("has_outcome", &self.outcome.is_some())
            .field("cancelled", &self.cancelled)
            .finish_non_exhaustive()
    }
}

/// Handle for manually completing or inspecting a deferred [`FakeWsTransport::connect`] handshake.
#[derive(Clone, Debug)]
pub struct FakeWsConnectHandle {
    state: Arc<Mutex<PendingConnectState>>,
}

impl FakeWsConnectHandle {
    /// Returns the [`WsConnectRequest`] once the caller has polled the connect future.
    #[must_use]
    pub fn request(&self) -> Option<WsConnectRequest> {
        lock_unpoisoned(&self.state).request.clone()
    }

    /// Returns `true` if the caller dropped the in-flight connect future before it resolved.
    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        lock_unpoisoned(&self.state).cancelled
    }

    /// Resolves the deferred handshake successfully and returns the new socket's [`FakeWsHandle`].
    #[must_use]
    pub fn resolve_ok(&self) -> FakeWsHandle {
        let handle = FakeWsHandle::new();
        let (transport, request, waker) = {
            let mut state = lock_unpoisoned(&self.state);
            let request = state.request.clone();
            state.outcome = Some(Ok(handle.clone()));
            (Arc::clone(&state.transport), request, state.waker.take())
        };
        if let Some(request) = request {
            handle.set_request(request);
        }
        lock_unpoisoned(&transport).connections.push(handle.clone());
        if let Some(waker) = waker {
            waker.wake();
        }
        handle
    }

    /// Fails the deferred handshake with `error` and wakes any waiting task.
    pub fn resolve_err(&self, error: ClientError) {
        let waker = {
            let mut state = lock_unpoisoned(&self.state);
            state.outcome = Some(Err(error));
            state.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

struct PendingConnectFuture {
    state: Arc<Mutex<PendingConnectState>>,
    completed: bool,
}

impl Future for PendingConnectFuture {
    type Output = Result<FakeWsHandle, ClientError>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let this = self.get_mut();
        let mut state = lock_unpoisoned(&this.state);
        if let Some(outcome) = state.outcome.take() {
            this.completed = true;
            state.waker = None;
            return Poll::Ready(outcome);
        }
        update_waker(&mut state.waker, cx.waker());
        Poll::Pending
    }
}

impl Drop for PendingConnectFuture {
    fn drop(&mut self) {
        if !self.completed {
            let mut state = lock_unpoisoned(&self.state);
            state.cancelled = true;
            state.waker = None;
        }
    }
}

impl FakeWsTransport {
    /// Creates a fake WebSocket transport that accepts connections by default.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Scripts the next [`WsTransport::connect`] call to fail with `error`.
    pub fn push_connect_error(&self, error: ClientError) {
        lock_unpoisoned(&self.state)
            .planned
            .push_back(PlannedConnect::Err(error));
    }

    /// Scripts the next [`WsTransport::connect`] call to succeed and returns its control handle.
    #[must_use]
    pub fn push_connect_ok(&self) -> FakeWsHandle {
        let handle = FakeWsHandle::new();
        lock_unpoisoned(&self.state)
            .planned
            .push_back(PlannedConnect::Ok(handle.clone()));
        handle
    }

    /// Scripts the next [`WsTransport::connect`] call to stay `Pending` until resolved via the
    /// returned [`FakeWsConnectHandle`].
    #[must_use]
    pub fn push_connect_pending(&self) -> FakeWsConnectHandle {
        let pending = Arc::new(Mutex::new(PendingConnectState {
            transport: Arc::clone(&self.state),
            request: None,
            outcome: None,
            waker: None,
            cancelled: false,
        }));
        lock_unpoisoned(&self.state)
            .planned
            .push_back(PlannedConnect::Pending(Arc::clone(&pending)));
        FakeWsConnectHandle { state: pending }
    }

    /// Returns a snapshot of every [`WsConnectRequest`] observed so far.
    #[must_use]
    pub fn connect_requests(&self) -> Vec<WsConnectRequest> {
        lock_unpoisoned(&self.state).connect_requests.clone()
    }

    /// Returns handles to all connections accepted so far, in connect order.
    #[must_use]
    pub fn connections(&self) -> Vec<FakeWsHandle> {
        lock_unpoisoned(&self.state).connections.clone()
    }
}

impl WsTransport for FakeWsTransport {
    type Sink = FakeWsSink;
    type Stream = FakeWsStream;

    fn connect(&self, request: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let planned = {
                let mut guard = lock_unpoisoned(&state);
                guard.connect_requests.push(request.clone());
                match guard.planned.pop_front() {
                    Some(PlannedConnect::Err(error)) => Err(error),
                    Some(PlannedConnect::Ok(handle)) => {
                        handle.set_request(request.clone());
                        guard.connections.push(handle.clone());
                        Ok(EitherConnect::Immediate(handle))
                    }
                    Some(PlannedConnect::Pending(pending)) => Ok(EitherConnect::Pending(pending)),
                    None => {
                        let handle = FakeWsHandle::new();
                        handle.set_request(request.clone());
                        guard.connections.push(handle.clone());
                        Ok(EitherConnect::Immediate(handle))
                    }
                }
            }?;
            let handle = match planned {
                EitherConnect::Immediate(handle) => handle,
                EitherConnect::Pending(pending) => {
                    {
                        let mut guard = lock_unpoisoned(&pending);
                        guard.request = Some(request.clone());
                        if let Some(Ok(handle)) = &guard.outcome {
                            handle.set_request(request);
                        }
                    }
                    PendingConnectFuture {
                        state: pending,
                        completed: false,
                    }
                    .await?
                }
            };
            Ok(WsConnection {
                sink: FakeWsSink {
                    inner: Arc::clone(&handle.inner),
                },
                stream: FakeWsStream {
                    inner: handle.inner,
                },
            })
        })
    }
}

enum EitherConnect {
    Immediate(FakeWsHandle),
    Pending(Arc<Mutex<PendingConnectState>>),
}

/// Test-side handle for driving and inspecting one fake WebSocket connection.
#[derive(Clone, Debug)]
pub struct FakeWsHandle {
    inner: Arc<Mutex<FakeWsInner>>,
}

#[derive(Default)]
struct FakeWsInner {
    request: Option<WsConnectRequest>,
    sent_frames: Vec<String>,
    client_close: Option<(u16, String)>,
    inbound: VecDeque<WsEvent>,
    closed: bool,
    recv_waker: Option<Waker>,
}

impl fmt::Debug for FakeWsInner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FakeWsInner")
            .field("request", &self.request)
            .field("sent_frames_len", &self.sent_frames.len())
            .field("client_close", &self.client_close)
            .field("inbound_len", &self.inbound.len())
            .field("closed", &self.closed)
            .finish_non_exhaustive()
    }
}

impl FakeWsHandle {
    fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(FakeWsInner::default())),
        }
    }

    fn set_request(&self, request: WsConnectRequest) {
        lock_unpoisoned(&self.inner).request = Some(request);
    }

    /// Returns the [`WsConnectRequest`] that opened this socket, if connected yet.
    #[must_use]
    pub fn request(&self) -> Option<WsConnectRequest> {
        lock_unpoisoned(&self.inner).request.clone()
    }

    /// Delivers a server text frame to the client's [`FakeWsStream`].
    ///
    /// Frames pushed after the socket is already closed are ignored.
    pub fn push_server_text(&self, text: impl Into<String>) {
        let waker = {
            let mut inner = lock_unpoisoned(&self.inner);
            if inner.closed {
                return;
            }
            inner.inbound.push_back(WsEvent::Text(text.into()));
            inner.recv_waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    /// Closes the socket from the server side, optionally attaching a diagnostic error.
    pub fn close_from_server(&self, error: Option<ClientError>) {
        let waker = {
            let mut inner = lock_unpoisoned(&self.inner);
            if inner.closed {
                return;
            }
            inner.closed = true;
            inner.inbound.push_back(WsEvent::Closed(error));
            inner.recv_waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    /// Returns a snapshot of all UTF-8 text frames sent by the client.
    #[must_use]
    pub fn sent_frames(&self) -> Vec<String> {
        lock_unpoisoned(&self.inner).sent_frames.clone()
    }

    /// Drains and returns all UTF-8 text frames sent by the client.
    #[must_use]
    pub fn take_sent_frames(&self) -> Vec<String> {
        std::mem::take(&mut lock_unpoisoned(&self.inner).sent_frames)
    }

    /// Returns the `(code, reason)` passed to [`WsSink::close`] when the client initiated close.
    #[must_use]
    pub fn client_close(&self) -> Option<(u16, String)> {
        lock_unpoisoned(&self.inner).client_close.clone()
    }

    /// Returns `true` once either side has closed the socket.
    #[must_use]
    pub fn is_closed(&self) -> bool {
        lock_unpoisoned(&self.inner).closed
    }
}

/// Outbound half of a fake WebSocket connection.
#[derive(Debug)]
pub struct FakeWsSink {
    inner: Arc<Mutex<FakeWsInner>>,
}

impl WsSink for FakeWsSink {
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<(), ClientError>> {
        let inner = Arc::clone(&self.inner);
        Box::pin(async move {
            let mut guard = lock_unpoisoned(&inner);
            if guard.closed {
                Err(ClientError::new(ErrorKind::Disconnected))
            } else {
                guard.sent_frames.push(text);
                Ok(())
            }
        })
    }

    fn close(&mut self, code: u16, reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
        let inner = Arc::clone(&self.inner);
        Box::pin(async move {
            let waker = {
                let mut guard = lock_unpoisoned(&inner);
                if guard.closed {
                    None
                } else {
                    guard.closed = true;
                    guard.client_close = Some((code, reason));
                    guard.inbound.push_back(WsEvent::Closed(None));
                    guard.recv_waker.take()
                }
            };
            if let Some(waker) = waker {
                waker.wake();
            }
            Ok(())
        })
    }
}

/// Inbound half of a fake WebSocket connection.
#[derive(Debug)]
pub struct FakeWsStream {
    inner: Arc<Mutex<FakeWsInner>>,
}

impl WsStream for FakeWsStream {
    fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
        Box::pin(FakeWsRecvFuture {
            inner: Arc::clone(&self.inner),
        })
    }
}

struct FakeWsRecvFuture {
    inner: Arc<Mutex<FakeWsInner>>,
}

impl Future for FakeWsRecvFuture {
    type Output = WsEvent;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut inner = lock_unpoisoned(&self.inner);
        if let Some(event) = inner.inbound.pop_front() {
            inner.recv_waker = None;
            return Poll::Ready(event);
        }
        if inner.closed {
            inner.recv_waker = None;
            return Poll::Ready(WsEvent::Closed(None));
        }
        update_waker(&mut inner.recv_waker, cx.waker());
        Poll::Pending
    }
}

impl Drop for FakeWsRecvFuture {
    fn drop(&mut self) {
        lock_unpoisoned(&self.inner).recv_waker = None;
    }
}

/// Deterministic [`Clock`] whose monotonic and wall-clock time advance only under test control.
#[derive(Clone, Debug, Default)]
pub struct FakeClock {
    state: Arc<Mutex<FakeClockState>>,
}

#[derive(Default)]
struct FakeClockState {
    now: CoreClock,
    next_waiter_id: u64,
    waiters: Vec<TimerWaiter>,
}

struct TimerWaiter {
    id: u64,
    deadline: MonotonicMs,
    waker: Waker,
}

impl fmt::Debug for FakeClockState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FakeClockState")
            .field("now", &self.now)
            .field("pending_timers", &self.waiters.len())
            .finish_non_exhaustive()
    }
}

impl FakeClock {
    /// Creates a fake clock starting at `initial`.
    #[must_use]
    pub fn new(initial: CoreClock) -> Self {
        Self {
            state: Arc::new(Mutex::new(FakeClockState {
                now: initial,
                next_waiter_id: 0,
                waiters: Vec::new(),
            })),
        }
    }

    /// Advances both monotonic and epoch timestamps by `delta_ms` and wakes due timers in
    /// `(deadline, registration)` order.
    pub fn advance_ms(&self, delta_ms: u64) {
        let mut ready = {
            let mut state = lock_unpoisoned(&self.state);
            state.now.monotonic_ms = state.now.monotonic_ms.saturating_add(delta_ms);
            let next_epoch = (i128::from(state.now.epoch_ms.0) + i128::from(delta_ms))
                .clamp(i128::from(i64::MIN), i128::from(i64::MAX));
            state.now.epoch_ms = EpochMs(i64::try_from(next_epoch).unwrap_or(i64::MAX));
            let now_mono = state.now.monotonic_ms;

            let mut due = Vec::new();
            let mut remaining = Vec::with_capacity(state.waiters.len());
            for waiter in state.waiters.drain(..) {
                if waiter.deadline <= now_mono {
                    due.push(waiter);
                } else {
                    remaining.push(waiter);
                }
            }
            state.waiters = remaining;
            due
        };
        ready.sort_by_key(|waiter| (waiter.deadline, waiter.id));
        for waiter in ready {
            waiter.waker.wake();
        }
    }

    /// Sets the wall-clock epoch timestamp without changing monotonic time.
    pub fn set_epoch_ms(&self, epoch_ms: EpochMs) {
        lock_unpoisoned(&self.state).now.epoch_ms = epoch_ms;
    }

    /// Returns the number of currently registered pending `sleep_until` timers.
    #[must_use]
    pub fn pending_timers(&self) -> usize {
        lock_unpoisoned(&self.state).waiters.len()
    }
}

impl Clock for FakeClock {
    fn now(&self) -> CoreClock {
        lock_unpoisoned(&self.state).now
    }

    fn sleep_until(&self, deadline: MonotonicMs) -> BoxFuture<'_, ()> {
        let waiter_id = {
            let mut state = lock_unpoisoned(&self.state);
            let id = state.next_waiter_id;
            state.next_waiter_id = state.next_waiter_id.wrapping_add(1);
            id
        };
        Box::pin(FakeSleepFuture {
            state: Arc::clone(&self.state),
            waiter_id,
            deadline,
        })
    }
}

struct FakeSleepFuture {
    state: Arc<Mutex<FakeClockState>>,
    waiter_id: u64,
    deadline: MonotonicMs,
}

impl Future for FakeSleepFuture {
    type Output = ();

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = lock_unpoisoned(&self.state);
        if state.now.monotonic_ms >= self.deadline {
            state.waiters.retain(|w| w.id != self.waiter_id);
            return Poll::Ready(());
        }
        if let Some(existing) = state.waiters.iter_mut().find(|w| w.id == self.waiter_id) {
            existing.waker.clone_from(cx.waker());
        } else {
            state.waiters.push(TimerWaiter {
                id: self.waiter_id,
                deadline: self.deadline,
                waker: cx.waker().clone(),
            });
        }
        Poll::Pending
    }
}

impl Drop for FakeSleepFuture {
    fn drop(&mut self) {
        let mut state = lock_unpoisoned(&self.state);
        state.waiters.retain(|w| w.id != self.waiter_id);
    }
}
