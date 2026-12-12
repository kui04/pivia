//! Native (`smol` / `async-io` + `ureq` + `async-tungstenite`) platform transport adapters.

use std::fmt;
use std::future::ready;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_io::Timer;
use async_tungstenite::WebSocketStream;
use async_tungstenite::smol::{ConnectStream, connect_async_with_tls_connector_and_config};
use async_tungstenite::tungstenite::Message;
use async_tungstenite::tungstenite::client::IntoClientRequest;
use async_tungstenite::tungstenite::http::header::{HeaderValue, SEC_WEBSOCKET_PROTOCOL};
use async_tungstenite::tungstenite::protocol::CloseFrame;
use async_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use futures_channel::oneshot;
use futures_rustls::TlsConnector;
use futures_util::sink::SinkExt;
use futures_util::stream::{SplitSink, SplitStream, StreamExt};
use rustls::crypto::{CryptoProvider, ring};
use rustls::{ClientConfig, RootCertStore};

use crate::http::{HttpMethod, HttpRequest, HttpResponse};
use crate::transport::{
    BoxFuture, Clock, HttpTransport, WsConnectFuture, WsConnectRequest, WsConnection, WsEvent,
    WsSink, WsStream, WsTransport,
};
use crate::{ClientError, ClockTime, EpochMs, ErrorKind, MonotonicMs};

/// Default global HTTP timeout and maximum response body size (matching the server's 32 MiB cap).
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_HTTP_BODY_BYTES: u64 = 32 * 1024 * 1024;

/// Native [`Clock`] backed by [`std::time::Instant`], [`SystemTime`], and [`async_io::Timer`].
#[derive(Clone, Debug)]
pub struct NativeClock {
    origin: Instant,
}

impl Default for NativeClock {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeClock {
    /// Creates a clock anchored at the current monotonic instant.
    #[must_use]
    pub fn new() -> Self {
        Self {
            origin: Instant::now(),
        }
    }
}

impl Clock for NativeClock {
    fn now(&self) -> ClockTime {
        let monotonic_ms = u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(u64::MAX);
        let epoch_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()
            .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
            .unwrap_or(i64::MAX);
        ClockTime {
            monotonic_ms: MonotonicMs(monotonic_ms),
            epoch_ms: EpochMs(epoch_ms),
        }
    }

    fn sleep_until(&self, deadline: MonotonicMs) -> BoxFuture<'_, ()> {
        let target = self.origin.checked_add(Duration::from_millis(deadline.0));
        match target {
            Some(at) if at > Instant::now() => Box::pin(async move {
                // Dropping `async_io::Timer` deregisters it from the reactor cleanly.
                let _ = Timer::at(at).await;
            }),
            _ => Box::pin(ready(())),
        }
    }
}

/// Dispatcher that runs blocking HTTP work off the async executor thread.
///
/// Defaults to [`blocking::unblock`]; desktop GPUI shells can pass a wrapper around
/// `BackgroundExecutor::spawn` so HTTP I/O shares GPUI's thread pool.
pub type BlockingSpawner = Arc<dyn Fn(Box<dyn FnOnce() + Send + 'static>) + Send + Sync>;

/// Native [`HttpTransport`] powered by `ureq` with `rustls` (`ring` + `webpki-roots`).
#[derive(Clone)]
pub struct NativeHttpTransport {
    agent: ureq::Agent,
    spawner: BlockingSpawner,
}

impl fmt::Debug for NativeHttpTransport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NativeHttpTransport")
            .field("agent", &"<ureq::Agent>")
            .finish_non_exhaustive()
    }
}

impl Default for NativeHttpTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeHttpTransport {
    /// Creates an HTTP transport dispatching requests through [`blocking::unblock`].
    #[must_use]
    pub fn new() -> Self {
        Self::with_blocking_spawner(Arc::new(|job| {
            blocking::unblock(job).detach();
        }))
    }

    /// Creates an HTTP transport that executes blocking `ureq` calls via `spawner`.
    #[must_use]
    pub fn with_blocking_spawner(spawner: BlockingSpawner) -> Self {
        let tls_config = ureq::tls::TlsConfig::builder()
            .provider(ureq::tls::TlsProvider::Rustls)
            .unversioned_rustls_crypto_provider(ring_crypto_provider())
            .build();
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(HTTP_TIMEOUT))
            .tls_config(tls_config)
            .build()
            .into();
        Self { agent, spawner }
    }
}

impl HttpTransport for NativeHttpTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
        let agent = self.agent.clone();
        let spawner = Arc::clone(&self.spawner);
        Box::pin(async move {
            let (tx, rx) = oneshot::channel();
            spawner(Box::new(move || {
                let _ = tx.send(execute_http_request(&agent, &request));
            }));
            rx.await.unwrap_or_else(|_| {
                Err(ClientError::with_message(
                    ErrorKind::Transport,
                    "HTTP worker task dropped before completing.",
                ))
            })
        })
    }
}

/// Executes one sans-IO `HttpRequest` synchronously on `agent`.
fn execute_http_request(
    agent: &ureq::Agent,
    request: &HttpRequest,
) -> Result<HttpResponse, ClientError> {
    let mut builder = ureq::http::Request::builder()
        .method(request.method.as_str())
        .uri(&request.url);
    for (name, value) in &request.headers {
        builder = builder.header(name, value);
    }
    if let Some(token) = &request.bearer_token {
        builder = builder.header("Authorization", format!("Bearer {}", token.expose_secret()));
    }

    let response = if let Some(body) = request.body.as_deref() {
        let http_req = builder.body(body).map_err(transport_error)?;
        agent.run(http_req).map_err(transport_error)?
    } else if matches!(
        request.method,
        HttpMethod::Post | HttpMethod::Put | HttpMethod::Patch
    ) {
        // An empty `&[u8]` yields `Content-Length: 0` instead of `Transfer-Encoding: chunked`,
        // which servers such as Fastify reject with 415 when `Content-Type` is omitted.
        let http_req = builder.body(&[][..]).map_err(transport_error)?;
        agent.run(http_req).map_err(transport_error)?
    } else {
        let http_req = builder.body(()).map_err(transport_error)?;
        agent.run(http_req).map_err(transport_error)?
    };

    let status = response.status().as_u16();
    let status_text = response.status().canonical_reason().map(str::to_owned);
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|val| (name.as_str().to_owned(), val.to_owned()))
        })
        .collect();
    let body = response
        .into_body()
        .into_with_config()
        .limit(MAX_HTTP_BODY_BYTES)
        .read_to_string()
        .map_err(transport_error)?;

    Ok(HttpResponse {
        status,
        status_text,
        headers,
        body,
    })
}

/// Native [`WsTransport`] powered by `async-tungstenite` on `smol` with `rustls` (`ring`).
#[derive(Clone, Debug)]
pub struct NativeWsTransport {
    tls_config: Arc<ClientConfig>,
}

impl Default for NativeWsTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeWsTransport {
    /// Creates a WebSocket connector using `ring` and bundled Mozilla root certificates.
    ///
    /// # Panics
    ///
    /// Never panics with the built-in `ring` provider, which supports `rustls` default TLS
    /// protocol versions.
    #[must_use]
    pub fn new() -> Self {
        let mut root_store = RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let tls_config = ClientConfig::builder_with_provider(ring_crypto_provider())
            .with_safe_default_protocol_versions()
            .expect("ring supports default TLS versions")
            .with_root_certificates(root_store)
            .with_no_client_auth();
        Self {
            tls_config: Arc::new(tls_config),
        }
    }
}

impl WsTransport for NativeWsTransport {
    type Sink = NativeWsSink;
    type Stream = NativeWsStream;

    fn connect(&self, request: WsConnectRequest) -> WsConnectFuture<'_, Self::Sink, Self::Stream> {
        let tls_config = Arc::clone(&self.tls_config);
        Box::pin(async move {
            let mut http_req = request
                .url()
                .into_client_request()
                .map_err(transport_error)?;
            let protocols = request.expose_subprotocols().join(", ");
            // Never log or include `protocols` in errors because it carries `pie.token.<secret>`.
            let header_value = HeaderValue::from_str(&protocols).map_err(|_invalid_header| {
                ClientError::with_message(
                    ErrorKind::Transport,
                    "Invalid WebSocket subprotocol header.",
                )
            })?;
            http_req
                .headers_mut()
                .insert(SEC_WEBSOCKET_PROTOCOL, header_value);

            let connector = TlsConnector::from(tls_config);
            let (ws_stream, _) =
                connect_async_with_tls_connector_and_config(http_req, Some(connector), None)
                    .await
                    .map_err(transport_error)?;
            let (sink, stream) = StreamExt::split(ws_stream);
            Ok(WsConnection {
                sink: NativeWsSink { sink },
                stream: NativeWsStream { stream },
            })
        })
    }
}

/// Outbound half of a [`NativeWsTransport`] connection.
pub struct NativeWsSink {
    sink: SplitSink<WebSocketStream<ConnectStream>, Message>,
}

impl fmt::Debug for NativeWsSink {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NativeWsSink").finish_non_exhaustive()
    }
}

impl WsSink for NativeWsSink {
    fn send(&mut self, text: String) -> BoxFuture<'_, Result<(), ClientError>> {
        Box::pin(async move {
            self.sink
                .send(Message::Text(text.into()))
                .await
                .map_err(transport_error)
        })
    }

    fn close(&mut self, code: u16, reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
        Box::pin(async move {
            let frame = CloseFrame {
                code: CloseCode::from(code),
                reason: reason.into(),
            };
            self.sink
                .send(Message::Close(Some(frame)))
                .await
                .map_err(transport_error)?;
            self.sink.close().await.map_err(transport_error)
        })
    }
}

/// Inbound half of a [`NativeWsTransport`] connection.
pub struct NativeWsStream {
    stream: SplitStream<WebSocketStream<ConnectStream>>,
}

impl fmt::Debug for NativeWsStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NativeWsStream").finish_non_exhaustive()
    }
}

impl WsStream for NativeWsStream {
    fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
        Box::pin(async move {
            loop {
                match self.stream.next().await {
                    Some(Ok(Message::Text(text))) => return WsEvent::Text(text.to_string()),
                    Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => {}
                    Some(Ok(Message::Binary(bytes))) => {
                        tracing::warn!(
                            len = bytes.len(),
                            "ignoring unexpected binary websocket frame"
                        );
                    }
                    Some(Ok(Message::Close(_))) | None => return WsEvent::Closed(None),
                    Some(Err(err)) => return WsEvent::Closed(Some(transport_error(err))),
                }
            }
        })
    }
}

fn ring_crypto_provider() -> Arc<CryptoProvider> {
    #[allow(
        deprecated,
        reason = "ring avoids aws-lc-rs CMake build dependencies and feature-unification ambiguity"
    )]
    Arc::new(ring::default_provider())
}

fn transport_error(err: impl fmt::Display) -> ClientError {
    ClientError::with_message(ErrorKind::Transport, err.to_string())
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;

    use async_tungstenite::tungstenite::accept_hdr;
    use async_tungstenite::tungstenite::handshake::server::{Request, Response};

    use super::*;
    use crate::{AuthToken, HostAddr};

    fn assert_send_sync<T: Send + Sync>() {}

    fn read_http_request(stream: &mut TcpStream) -> String {
        let mut raw = Vec::new();
        let mut buf = [0_u8; 1024];
        let header_end = loop {
            let n = stream.read(&mut buf).expect("read request bytes");
            assert!(n > 0, "unexpected EOF reading headers");
            raw.extend_from_slice(&buf[..n]);
            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let headers = String::from_utf8_lossy(&raw[..header_end]).into_owned();
        let content_len = headers
            .lines()
            .find_map(|line| {
                let (name, val) = line.split_once(':')?;
                if name.eq_ignore_ascii_case("content-length") {
                    val.trim().parse::<usize>().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);
        while raw.len() < header_end + content_len {
            let n = stream.read(&mut buf).expect("read request body");
            assert!(n > 0, "unexpected EOF reading body");
            raw.extend_from_slice(&buf[..n]);
        }
        String::from_utf8(raw).expect("valid UTF-8 HTTP request")
    }

    #[test]
    fn native_transports_are_send_and_sync() {
        assert_send_sync::<NativeClock>();
        assert_send_sync::<NativeHttpTransport>();
        assert_send_sync::<NativeWsTransport>();
    }

    #[test]
    fn native_clock_advances_and_sleeps_until_deadline() {
        let clock = NativeClock::new();
        let start = clock.now();
        async_io::block_on(async {
            clock.sleep_until(start.monotonic_ms).await;
            let target = start.monotonic_ms.saturating_add(20);
            clock.sleep_until(target).await;
        });
        let end = clock.now();
        assert!(end.monotonic_ms.0 >= start.monotonic_ms.0 + 15);
    }

    #[test]
    fn native_http_transport_executes_requests_with_custom_spawner() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback port");
        let addr = listener.local_addr().expect("listener address");

        let server = thread::spawn(move || {
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().expect("accept HTTP client");
                let raw = read_http_request(&mut stream);
                if raw.starts_with("POST /api/test ") {
                    let lower = raw.to_ascii_lowercase();
                    assert!(lower.contains("authorization: bearer secret-tok"));
                    assert!(lower.contains("x-test: yes"));
                    assert!(raw.ends_with(r#"{"ok":true}"#));
                    let body = r#"{"accepted":true}"#;
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Reply: pong\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .expect("write 200 response");
                } else if raw.starts_with("POST /api/empty ") {
                    let lower = raw.to_ascii_lowercase();
                    assert!(lower.contains("content-length: 0"));
                    assert!(!lower.contains("transfer-encoding"));
                    let body = r#"{"ok":true}"#;
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .expect("write empty POST 200 response");
                } else {
                    assert!(raw.starts_with("GET /api/fail "));
                    let body = r#"{"error":"nope"}"#;
                    write!(
                        stream,
                        "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .expect("write 401 response");
                }
            }
        });

        let calls = Arc::new(AtomicUsize::new(0));
        let calls_for_spawner = Arc::clone(&calls);
        let spawner: BlockingSpawner = Arc::new(move |job| {
            calls_for_spawner.fetch_add(1, Ordering::Relaxed);
            blocking::unblock(job).detach();
        });
        let http = NativeHttpTransport::with_blocking_spawner(spawner);

        async_io::block_on(async {
            let res = http
                .send(HttpRequest {
                    method: HttpMethod::Post,
                    url: format!("http://{addr}/api/test"),
                    headers: vec![
                        ("Content-Type".into(), "application/json".into()),
                        ("X-Test".into(), "yes".into()),
                    ],
                    bearer_token: Some(AuthToken::parse("secret-tok").expect("valid token")),
                    body: Some(r#"{"ok":true}"#.into()),
                })
                .await
                .expect("POST request succeeds");
            assert_eq!(res.status, 200);
            assert_eq!(res.header("x-reply"), Some("pong"));
            assert_eq!(res.body, r#"{"accepted":true}"#);

            let empty_post = http
                .send(HttpRequest {
                    method: HttpMethod::Post,
                    url: format!("http://{addr}/api/empty"),
                    headers: vec![("Accept".into(), "application/json".into())],
                    bearer_token: None,
                    body: None,
                })
                .await
                .expect("empty POST request succeeds");
            assert_eq!(empty_post.status, 200);
            assert_eq!(empty_post.body, r#"{"ok":true}"#);

            let err_res = http
                .send(HttpRequest {
                    method: HttpMethod::Get,
                    url: format!("http://{addr}/api/fail"),
                    headers: Vec::new(),
                    bearer_token: None,
                    body: None,
                })
                .await
                .expect("401 returns HttpResponse rather than Err");
            assert_eq!(err_res.status, 401);
            assert_eq!(err_res.body, r#"{"error":"nope"}"#);
        });

        assert_eq!(calls.load(Ordering::Relaxed), 3);
        server.join().expect("server thread exits cleanly");
    }

    #[test]
    fn native_ws_transport_sends_subprotocols_text_and_close() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind WS loopback port");
        let addr = listener.local_addr().expect("listener address");

        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept WS client");
            let mut ws = accept_hdr(stream, |req: &Request, mut resp: Response| {
                let offered = req
                    .headers()
                    .get("sec-websocket-protocol")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default();
                assert_eq!(offered, "pie.v1, pie.token.tok-123");
                resp.headers_mut().insert(
                    "Sec-WebSocket-Protocol",
                    "pie.v1".parse().expect("valid header"),
                );
                Ok(resp)
            })
            .expect("accept WebSocket handshake");

            let inbound = ws.read().expect("read ping frame");
            assert_eq!(inbound, Message::Text("ping".into()));
            ws.send(Message::Text("pong".into()))
                .expect("send pong frame");

            let close = ws.read().expect("read close frame");
            match close {
                Message::Close(Some(frame)) => {
                    assert_eq!(u16::from(frame.code), 1000);
                    assert_eq!(frame.reason.as_str(), "bye");
                    let _ = ws.close(None);
                    let _ = ws.flush();
                }
                other => panic!("expected close frame, got {other:?}"),
            }
        });

        let host: HostAddr = format!("http://{addr}")
            .parse()
            .expect("valid loopback host");
        let token = AuthToken::parse("tok-123").expect("valid token");
        let ws = NativeWsTransport::new();

        async_io::block_on(async {
            let mut conn = ws
                .connect(WsConnectRequest::new(&host, Some(token)))
                .await
                .expect("connect WS");
            conn.sink.send("ping".into()).await.expect("send ping");
            assert_eq!(conn.stream.recv().await, WsEvent::Text("pong".into()));
            conn.sink.close(1000, "bye".into()).await.expect("close WS");
            assert_eq!(conn.stream.recv().await, WsEvent::Closed(None));
        });

        server.join().expect("WS server thread exits cleanly");
    }
}
