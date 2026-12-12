//! Browser (`wasm32`: `gloo-net` + `gloo-timers` + `web-sys`) platform transport adapters.

use std::cell::RefCell;
use std::fmt;
use std::rc::Rc;

use async_channel::{Sender as ChannelSender, unbounded};
use futures_channel::oneshot;
use gloo_net::http::{Method as GlooMethod, RequestBuilder};
use gloo_timers::future::TimeoutFuture;
use js_sys::Array;
use wasm_bindgen::JsCast;
use wasm_bindgen::closure::Closure;
use web_sys::{CloseEvent, ErrorEvent, MessageEvent, WebSocket};

use crate::http::{HttpMethod, HttpRequest, HttpResponse};
use crate::transport::{
    BoxFuture, Clock, HttpTransport, WsConnectFuture, WsConnectRequest, WsConnection, WsEvent,
    WsSink, WsStream, WsTransport,
};
use crate::{ClientError, ClockTime, EpochMs, ErrorKind, MonotonicMs};

/// Maximum single `setTimeout` delay in JS before wrapping around signed 32-bit milliseconds.
const MAX_TIMEOUT_CHUNK_MS: u64 = 2_147_483_647;

/// Maximum exact integer representable without loss in IEEE 754 `f64` (`2^53 - 1`).
const MAX_EXACT_JS_INT_F64: f64 = 9_007_199_254_740_991.0;

type HandshakeSender = Rc<RefCell<Option<oneshot::Sender<Result<(), ClientError>>>>>;

/// Browser [`Clock`] backed by `performance.now()`, `Date.now()`, and `setTimeout`.
#[derive(Clone, Copy, Debug, Default)]
pub struct WasmClock;

impl WasmClock {
    /// Creates a browser clock instance.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }
}

impl Clock for WasmClock {
    fn now(&self) -> ClockTime {
        let perf_now_ms = web_sys::window()
            .and_then(|window| window.performance())
            .map_or_else(js_sys::Date::now, |perf| perf.now());
        let monotonic_ms = f64_to_non_neg_u64(perf_now_ms);
        let epoch_ms = i64::try_from(f64_to_non_neg_u64(js_sys::Date::now())).unwrap_or(i64::MAX);
        ClockTime {
            monotonic_ms: MonotonicMs(monotonic_ms),
            epoch_ms: EpochMs(epoch_ms),
        }
    }

    fn sleep_until(&self, deadline: MonotonicMs) -> BoxFuture<'_, ()> {
        let clock = *self;
        Box::pin(async move {
            loop {
                let now_ms = clock.now().monotonic_ms.0;
                if now_ms >= deadline.0 {
                    break;
                }
                let remaining = deadline.0.saturating_sub(now_ms).min(MAX_TIMEOUT_CHUNK_MS);
                let chunk_ms = u32::try_from(remaining).unwrap_or(u32::MAX);
                // Dropping `TimeoutFuture` clears the JS timer handle automatically.
                TimeoutFuture::new(chunk_ms).await;
            }
        })
    }
}

/// Browser [`HttpTransport`] backed by `gloo_net::http` (`fetch`).
#[derive(Clone, Copy, Debug, Default)]
pub struct WasmHttpTransport;

impl WasmHttpTransport {
    /// Creates a browser `fetch` transport.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }
}

impl HttpTransport for WasmHttpTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
        Box::pin(async move {
            let method = match request.method {
                HttpMethod::Delete => GlooMethod::DELETE,
                HttpMethod::Get => GlooMethod::GET,
                HttpMethod::Patch => GlooMethod::PATCH,
                HttpMethod::Post => GlooMethod::POST,
                HttpMethod::Put => GlooMethod::PUT,
            };

            let mut builder = RequestBuilder::new(&request.url).method(method);
            for (name, value) in &request.headers {
                builder = builder.header(name, value);
            }
            if let Some(token) = &request.bearer_token {
                builder = builder.header(
                    "Authorization",
                    &format!("Bearer {}", token.expose_secret()),
                );
            }

            let response = if let Some(body) = request.body.as_deref() {
                builder
                    .body(body)
                    .map_err(transport_error)?
                    .send()
                    .await
                    .map_err(transport_error)?
            } else {
                builder.send().await.map_err(transport_error)?
            };

            let status = response.status();
            let raw_status_text = response.status_text();
            let status_text = (!raw_status_text.is_empty()).then_some(raw_status_text);
            let headers = response.headers().entries().collect();
            let body = response.text().await.map_err(transport_error)?;

            Ok(HttpResponse {
                status,
                status_text,
                headers,
                body,
            })
        })
    }
}

/// Browser [`WsTransport`] backed by `web_sys::WebSocket`.
#[derive(Clone, Copy, Debug, Default)]
pub struct WasmWsTransport;

impl WasmWsTransport {
    /// Creates a browser WebSocket connector.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }
}

/// Ensures browser event closures are detached when the socket stream drops.
struct WsListenerGuard {
    ws: WebSocket,
    _onopen: Closure<dyn FnMut()>,
    _onmessage: Closure<dyn FnMut(MessageEvent)>,
    _onerror: Closure<dyn FnMut(ErrorEvent)>,
    _onclose: Closure<dyn FnMut(CloseEvent)>,
}

impl Drop for WsListenerGuard {
    fn drop(&mut self) {
        self.ws.set_onopen(None);
        self.ws.set_onmessage(None);
        self.ws.set_onerror(None);
        self.ws.set_onclose(None);
    }
}

/// Closes an in-progress handshake socket if `connect()` is cancelled before opening.
struct ConnectAbortGuard {
    ws: Option<WebSocket>,
}

impl Drop for ConnectAbortGuard {
    fn drop(&mut self) {
        if let Some(ws) = self.ws.take() {
            let _ = ws.close();
        }
    }
}

impl WsTransport for WasmWsTransport {
    type Sink = WasmWsSink;
    type Stream = WasmWsStream;

    fn connect(&self, request: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
        Box::pin(async move {
            let protocols = Array::new();
            for proto in request.expose_subprotocols() {
                protocols.push(&proto.into());
            }
            // Never log `protocols` or include JS subprotocol values in errors.
            let ws =
                WebSocket::new_with_str_sequence(request.url(), &protocols).map_err(|_js| {
                    ClientError::with_message(
                        ErrorKind::Transport,
                        "Failed to open browser WebSocket.",
                    )
                })?;

            let (handshake_tx, handshake_rx) = oneshot::channel();
            let handshake_tx: HandshakeSender = Rc::new(RefCell::new(Some(handshake_tx)));
            let (event_tx, event_rx) = unbounded();

            let guard = attach_socket_listeners(&ws, &handshake_tx, &event_tx);
            let mut abort_guard = ConnectAbortGuard { ws: Some(ws) };

            match handshake_rx.await {
                Ok(Ok(())) => {
                    let ws = abort_guard.ws.take().expect("socket present while armed");
                    Ok(WsConnection {
                        sink: WasmWsSink { ws },
                        stream: WasmWsStream {
                            rx: event_rx,
                            _guard: guard,
                        },
                    })
                }
                Ok(Err(err)) => Err(err),
                Err(_canceled) => Err(ClientError::with_message(
                    ErrorKind::Transport,
                    "Browser WebSocket handshake cancelled.",
                )),
            }
        })
    }
}

fn attach_socket_listeners(
    ws: &WebSocket,
    handshake_tx: &HandshakeSender,
    event_tx: &ChannelSender<WsEvent>,
) -> WsListenerGuard {
    let onopen = {
        let handshake_tx = Rc::clone(handshake_tx);
        Closure::own_assert_unwind_safe(move || {
            if let Some(tx) = handshake_tx.borrow_mut().take() {
                let _ = tx.send(Ok(()));
            }
        })
    };

    let onmessage = {
        let event_tx = event_tx.clone();
        Closure::own_assert_unwind_safe(move |event: MessageEvent| {
            if let Some(text) = event.data().as_string() {
                let _ = event_tx.try_send(WsEvent::Text(text));
            } else {
                tracing::warn!("ignoring non-text browser websocket frame");
            }
        })
    };

    let onerror = {
        let handshake_tx = Rc::clone(handshake_tx);
        let event_tx = event_tx.clone();
        Closure::own_assert_unwind_safe(move |event: ErrorEvent| {
            let msg = event.message();
            let err = ClientError::with_message(
                ErrorKind::Transport,
                if msg.is_empty() {
                    "Browser WebSocket error.".to_owned()
                } else {
                    msg
                },
            );
            if let Some(tx) = handshake_tx.borrow_mut().take() {
                let _ = tx.send(Err(err));
            } else {
                let _ = event_tx.try_send(WsEvent::Closed(Some(err)));
                event_tx.close();
            }
        })
    };

    let onclose = {
        let handshake_tx = Rc::clone(handshake_tx);
        let event_tx = event_tx.clone();
        Closure::own_assert_unwind_safe(move |event: CloseEvent| {
            if let Some(tx) = handshake_tx.borrow_mut().take() {
                let _ = tx.send(Err(ClientError::with_message(
                    ErrorKind::Transport,
                    format!(
                        "WebSocket closed before opening (code {}): {}",
                        event.code(),
                        event.reason()
                    ),
                )));
            } else {
                let _ = event_tx.try_send(WsEvent::Closed(None));
                event_tx.close();
            }
        })
    };

    ws.set_onopen(Some(onopen.as_ref().unchecked_ref()));
    ws.set_onmessage(Some(onmessage.as_ref().unchecked_ref()));
    ws.set_onerror(Some(onerror.as_ref().unchecked_ref()));
    ws.set_onclose(Some(onclose.as_ref().unchecked_ref()));

    WsListenerGuard {
        ws: ws.clone(),
        _onopen: onopen,
        _onmessage: onmessage,
        _onerror: onerror,
        _onclose: onclose,
    }
}

/// Outbound half of a [`WasmWsTransport`] connection.
pub struct WasmWsSink {
    ws: WebSocket,
}

impl fmt::Debug for WasmWsSink {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WasmWsSink").finish_non_exhaustive()
    }
}

impl WsSink for WasmWsSink {
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<(), ClientError>> {
        Box::pin(async move {
            self.ws
                .send_with_str(&text)
                .map_err(|js| js_transport_error("Failed to send browser WebSocket frame.", &js))
        })
    }

    fn close(&mut self, code: u16, reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
        Box::pin(async move {
            self.ws
                .close_with_code_and_reason(code, &reason)
                .map_err(|js| js_transport_error("Failed to close browser WebSocket.", &js))
        })
    }
}

/// Inbound half of a [`WasmWsTransport`] connection.
pub struct WasmWsStream {
    rx: async_channel::Receiver<WsEvent>,
    _guard: WsListenerGuard,
}

impl fmt::Debug for WasmWsStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WasmWsStream").finish_non_exhaustive()
    }
}

impl WsStream for WasmWsStream {
    fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
        Box::pin(async move {
            match self.rx.recv().await {
                Ok(event) => event,
                Err(_closed) => WsEvent::Closed(None),
            }
        })
    }
}

fn f64_to_non_neg_u64(value: f64) -> u64 {
    if !value.is_finite() || value <= 0.0 {
        return 0;
    }
    let clamped = value.trunc().min(MAX_EXACT_JS_INT_F64);
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to finite non-negative integers <= 2^53 - 1"
    )]
    {
        clamped as u64
    }
}

fn transport_error(err: impl fmt::Display) -> ClientError {
    ClientError::with_message(ErrorKind::Transport, err.to_string())
}

fn js_transport_error(fallback: &str, js: &wasm_bindgen::JsValue) -> ClientError {
    let message = js.as_string().unwrap_or_else(|| fallback.to_owned());
    ClientError::with_message(ErrorKind::Transport, message)
}
