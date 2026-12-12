//! Platform-agnostic async transport traits and deterministic in-memory fakes.
//!
//! Concrete platform adapters (`ureq`/`async-tungstenite`/`async-io` on native targets and
//! `gloo-net`/`web-sys` on `wasm32`) implement [`HttpTransport`], [`WsTransport`], and [`Clock`].
//! Futures and trait bounds require `Send`/`Sync` on native targets while remaining unrestricted on
//! `wasm32` where browser APIs are single-threaded.

#[cfg(any(test, feature = "test-util"))]
pub mod fake;
#[cfg(not(target_arch = "wasm32"))]
pub mod native;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

use std::pin::Pin;
#[cfg(target_arch = "wasm32")]
use std::rc::Rc;
use std::sync::Arc;

use pie_protocol::{WS_AUTH_TOKEN_PROTOCOL_PREFIX, WS_SUBPROTOCOL};

use crate::http::{HttpRequest, HttpResponse};
use crate::{AuthToken, ClientError, ClockTime, HostAddr, MonotonicMs};

/// Platform-conditional `Send` marker (`Send` on native targets, unrestricted on `wasm32`).
#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSend: Send {}

#[cfg(not(target_arch = "wasm32"))]
impl<T: Send + ?Sized> MaybeSend for T {}

/// Platform-conditional `Send` marker (`Send` on native targets, unrestricted on `wasm32`).
#[cfg(target_arch = "wasm32")]
pub trait MaybeSend {}

#[cfg(target_arch = "wasm32")]
impl<T: ?Sized> MaybeSend for T {}

/// Platform-conditional `Sync` marker (`Sync` on native targets, unrestricted on `wasm32`).
#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSync: Sync {}

#[cfg(not(target_arch = "wasm32"))]
impl<T: Sync + ?Sized> MaybeSync for T {}

/// Platform-conditional `Sync` marker (`Sync` on native targets, unrestricted on `wasm32`).
#[cfg(target_arch = "wasm32")]
pub trait MaybeSync {}

#[cfg(target_arch = "wasm32")]
impl<T: ?Sized> MaybeSync for T {}

/// Boxed future that is `Send` on native targets and `!Send` on `wasm32`.
#[cfg(not(target_arch = "wasm32"))]
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Boxed future that is `Send` on native targets and `!Send` on `wasm32`.
#[cfg(target_arch = "wasm32")]
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + 'a>>;

/// Parameters for opening one multiplexed `/ws` connection.
///
/// Always built from a validated [`HostAddr`], so `url` never carries credentials or query
/// strings, and `Debug` is safe to log because [`AuthToken`] redacts the bearer secret.
#[derive(Clone, Debug)]
pub struct WsConnectRequest {
    url: String,
    bearer_token: Option<AuthToken>,
}

impl WsConnectRequest {
    /// Builds a WebSocket handshake request for `host` and an optional `bearer_token`.
    #[must_use]
    pub fn new(host: &HostAddr, bearer_token: Option<AuthToken>) -> Self {
        Self {
            url: host.ws_url().to_owned(),
            bearer_token,
        }
    }

    /// Full `ws://` or `wss://` endpoint URL derived from [`HostAddr::ws_url`].
    #[must_use]
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Optional bearer token attached to the handshake.
    #[must_use]
    pub fn bearer_token(&self) -> Option<&AuthToken> {
        self.bearer_token.as_ref()
    }

    /// Returns the `Sec-WebSocket-Protocol` entries for the handshake.
    ///
    /// Always starts with [`WS_SUBPROTOCOL`], followed by `pie.token.<token>` when a bearer token
    /// is present. The second entry carries the raw secret and must not be logged.
    #[must_use]
    pub fn expose_subprotocols(&self) -> Vec<String> {
        match &self.bearer_token {
            Some(token) => vec![
                WS_SUBPROTOCOL.to_owned(),
                format!("{WS_AUTH_TOKEN_PROTOCOL_PREFIX}{}", token.expose_secret()),
            ],
            None => vec![WS_SUBPROTOCOL.to_owned()],
        }
    }
}

/// Inbound event produced by an open [`WsStream`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WsEvent {
    /// A UTF-8 text frame delivered by the server.
    Text(String),
    /// The socket closed cleanly or due to a transport error.
    Closed(Option<ClientError>),
}

/// Platform-agnostic HTTP transport executing sans-IO [`HttpRequest`] values.
pub trait HttpTransport: MaybeSend + MaybeSync {
    /// Sends `request` and resolves to the raw [`HttpResponse`], or [`crate::ErrorKind::Transport`]
    /// when the network call fails before a response is received.
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>>;
}

impl<T: HttpTransport + ?Sized> HttpTransport for Arc<T> {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
        (**self).send(request)
    }
}

#[cfg(target_arch = "wasm32")]
impl<T: HttpTransport + ?Sized> HttpTransport for Rc<T> {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
        (**self).send(request)
    }
}

/// Outbound half of an open WebSocket connection.
pub trait WsSink: MaybeSend {
    /// Sends one UTF-8 text frame on the open socket.
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<(), ClientError>>;

    /// Initiates a WebSocket close handshake with `code` and `reason`.
    fn close(&mut self, code: u16, reason: String) -> BoxFuture<'_, Result<(), ClientError>>;
}

impl<T: WsSink + ?Sized> WsSink for Box<T> {
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<(), ClientError>> {
        (**self).send(text)
    }

    fn close(&mut self, code: u16, reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
        (**self).close(code, reason)
    }
}

/// Inbound half of an open WebSocket connection.
pub trait WsStream: MaybeSend {
    /// Waits for the next server text frame or socket closure.
    ///
    /// # Cancellation safety
    ///
    /// Implementations must be cancellation-safe: dropping the returned future before it resolves
    /// must not consume or lose an inbound frame.
    fn recv(&mut self) -> BoxFuture<'_, WsEvent>;
}

impl<T: WsStream + ?Sized> WsStream for Box<T> {
    fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
        (**self).recv()
    }
}

/// Split outbound and inbound halves of an open WebSocket connection.
#[derive(Debug)]
pub struct WsConnection<S, R> {
    /// Outbound frame sender.
    pub sink: S,
    /// Inbound event receiver.
    pub stream: R,
}

/// Future returned by [`WsTransport::connect`].
pub type WsConnectFuture<'a, S, R> = BoxFuture<'a, Result<WsConnection<S, R>, ClientError>>;

/// Platform-agnostic WebSocket connector returning split outbound and inbound halves.
pub trait WsTransport: MaybeSend + MaybeSync {
    /// Outbound frame sender for a connected socket.
    type Sink: WsSink + 'static;
    /// Inbound event receiver for a connected socket.
    type Stream: WsStream + 'static;

    /// Opens a WebSocket connection using `request`'s URL and subprotocols.
    fn connect(&self, request: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream>;
}

impl<T: WsTransport + ?Sized> WsTransport for Arc<T> {
    type Sink = T::Sink;
    type Stream = T::Stream;

    fn connect(&self, request: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
        (**self).connect(request)
    }
}

#[cfg(target_arch = "wasm32")]
impl<T: WsTransport + ?Sized> WsTransport for Rc<T> {
    type Sink = T::Sink;
    type Stream = T::Stream;

    fn connect(&self, request: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
        (**self).connect(request)
    }
}

/// Platform-agnostic clock supplying monotonic/wall timestamps and timer wakeups.
pub trait Clock: MaybeSend + MaybeSync {
    /// Returns the current monotonic and wall-clock timestamps.
    fn now(&self) -> ClockTime;

    /// Resolves once [`Clock::now`]'s `monotonic_ms` reaches or exceeds `deadline`.
    ///
    /// # Cancellation safety
    ///
    /// Dropping the returned future before `deadline` cancels the timer registration cleanly.
    fn sleep_until(&self, deadline: MonotonicMs) -> BoxFuture<'_, ()>;
}

impl<T: Clock + ?Sized> Clock for Arc<T> {
    fn now(&self) -> ClockTime {
        (**self).now()
    }

    fn sleep_until(&self, deadline: MonotonicMs) -> BoxFuture<'_, ()> {
        (**self).sleep_until(deadline)
    }
}

#[cfg(target_arch = "wasm32")]
impl<T: Clock + ?Sized> Clock for Rc<T> {
    fn now(&self) -> ClockTime {
        (**self).now()
    }

    fn sleep_until(&self, deadline: MonotonicMs) -> BoxFuture<'_, ()> {
        (**self).sleep_until(deadline)
    }
}
