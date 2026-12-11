//! Tests for the platform-agnostic transport traits and deterministic in-memory fakes.

use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll, Wake, Waker};

use pie_client::http::{HttpResponse, build_health_request};
use pie_client::transport::fake::{FakeClock, FakeHttpTransport, FakeWsTransport};
use pie_client::transport::{
    Clock, HttpTransport, WsConnectRequest, WsConnection, WsEvent, WsSink, WsStream, WsTransport,
};
use pie_client::{AuthToken, ClientError, CoreClock, EpochMs, ErrorKind, HostAddr, MonotonicMs};
use pie_protocol::{WS_AUTH_TOKEN_PROTOCOL_PREFIX, WS_SUBPROTOCOL};

#[derive(Default)]
struct CountingWaker {
    wakes: AtomicUsize,
}

impl Wake for CountingWaker {
    fn wake(self: Arc<Self>) {
        self.wakes.fetch_add(1, Ordering::SeqCst);
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.wakes.fetch_add(1, Ordering::SeqCst);
    }
}

fn poll_once<F: Future + Unpin>(fut: &mut F, counter: &Arc<CountingWaker>) -> Poll<F::Output> {
    let waker = Waker::from(Arc::clone(counter));
    let mut cx = Context::from_waker(&waker);
    Pin::new(fut).poll(&mut cx)
}

fn ready_now<F: Future>(fut: F) -> F::Output {
    let counter = Arc::new(CountingWaker::default());
    let mut fut = Box::pin(fut);
    match poll_once(&mut fut, &counter) {
        Poll::Ready(value) => value,
        Poll::Pending => panic!("future was unexpectedly pending"),
    }
}

#[test]
fn ws_connect_request_builds_subprotocols_and_redacts_debug() {
    let host = HostAddr::parse("https://pie.example.com/app/").expect("valid host");
    let anon = WsConnectRequest::new(&host, None);
    assert_eq!(anon.url(), "wss://pie.example.com/app/ws");
    assert!(anon.bearer_token().is_none());
    assert_eq!(anon.expose_subprotocols(), vec![WS_SUBPROTOCOL.to_owned()]);

    let token = AuthToken::parse("secret_token_42").expect("valid token");
    let authed = WsConnectRequest::new(&host, Some(token));
    assert_eq!(
        authed.bearer_token().map(AuthToken::expose_secret),
        Some("secret_token_42")
    );
    assert_eq!(
        authed.expose_subprotocols(),
        vec![
            WS_SUBPROTOCOL.to_owned(),
            format!("{WS_AUTH_TOKEN_PROTOCOL_PREFIX}secret_token_42"),
        ]
    );
    let debug = format!("{authed:?}");
    assert!(!debug.contains("secret_token_42"));
    assert!(debug.contains("wss://pie.example.com/app/ws"));
}

#[test]
fn fake_http_transport_records_lazily_and_supports_deferred_responses() {
    let transport = Arc::new(FakeHttpTransport::new());
    let host = HostAddr::parse("http://localhost:3000").expect("valid host");
    let req = build_health_request(&host);

    transport.push_ok(HttpResponse {
        status: 200,
        status_text: Some("OK".to_owned()),
        headers: Vec::new(),
        body: r#"{"ok":true}"#.to_owned(),
    });

    // Dropping an unpolled future must not record a request or consume the queued response.
    let unpolled = transport.send(req.clone());
    drop(unpolled);
    assert!(transport.requests().is_empty());

    let resp = ready_now(transport.send(req.clone())).expect("queued response");
    assert_eq!(resp.status, 200);
    assert_eq!(transport.take_requests()[0].url, req.url);

    // Deferred response stays Pending until completed and wakes the registered waker.
    let responder = transport.push_pending_response();
    let waker = Arc::new(CountingWaker::default());
    let mut fut = transport.send(req.clone());
    assert!(responder.request().is_none());
    assert!(poll_once(&mut fut, &waker).is_pending());
    assert_eq!(
        responder.request().as_ref().map(|r| r.url.as_str()),
        Some(req.url.as_str())
    );
    assert!(!responder.is_cancelled());

    responder.respond(Ok(HttpResponse {
        status: 204,
        status_text: None,
        headers: Vec::new(),
        body: String::new(),
    }));
    assert_eq!(waker.wakes.load(Ordering::SeqCst), 1);
    match poll_once(&mut fut, &waker) {
        Poll::Ready(Ok(resp)) => assert_eq!(resp.status, 204),
        other => panic!("expected Ready(Ok(204)), got {other:?}"),
    }
    drop(fut);
    assert!(!responder.is_cancelled());

    // Dropping an in-flight deferred request marks it cancelled.
    let cancelled = transport.push_pending_response();
    let mut cancelled_fut = transport.send(req.clone());
    assert!(poll_once(&mut cancelled_fut, &waker).is_pending());
    drop(cancelled_fut);
    assert!(cancelled.is_cancelled());

    transport.push_error(ClientError::new(ErrorKind::Timeout));
    assert_eq!(
        ready_now(transport.send(req.clone()))
            .expect_err("queued error")
            .kind(),
        &ErrorKind::Timeout
    );

    let err = ready_now(transport.send(req)).expect_err("empty queue fails");
    assert_eq!(err.kind(), &ErrorKind::Transport);
}

#[test]
fn fake_ws_transport_supports_handshake_errors_split_io_and_closing() {
    let transport = Arc::new(FakeWsTransport::new());
    let host = HostAddr::parse("http://localhost:3000").expect("valid host");
    let req = WsConnectRequest::new(&host, None);

    transport.push_connect_error(ClientError::new(ErrorKind::Disconnected));
    let err = ready_now(transport.connect(req.clone())).expect_err("planned error");
    assert_eq!(err.kind(), &ErrorKind::Disconnected);

    let handle = transport.push_connect_ok();
    // Frames pushed before connect completes are buffered for post-connect delivery.
    handle.push_server_text("early");
    let WsConnection { sink, mut stream } =
        ready_now(transport.connect(req.clone())).expect("connected");
    assert_eq!(transport.connect_requests().len(), 2);
    assert_eq!(transport.connections().len(), 1);
    assert_eq!(
        handle.request().as_ref().map(WsConnectRequest::url),
        Some(req.url())
    );
    assert_eq!(ready_now(stream.recv()), WsEvent::Text("early".to_owned()));

    // Waker replacement and drop cleanup on pending recv.
    let waker_a = Arc::new(CountingWaker::default());
    let waker_b = Arc::new(CountingWaker::default());
    let mut recv_fut = stream.recv();
    assert_eq!(poll_once(&mut recv_fut, &waker_a), Poll::Pending);
    assert_eq!(poll_once(&mut recv_fut, &waker_b), Poll::Pending);
    drop(recv_fut);

    // Pushing a frame after dropping recv_fut must not fire either dropped waker.
    handle.push_server_text(r#"{"type":"heartbeat"}"#);
    assert_eq!(waker_a.wakes.load(Ordering::SeqCst), 0);
    assert_eq!(waker_b.wakes.load(Ordering::SeqCst), 0);
    assert_eq!(
        ready_now(stream.recv()),
        WsEvent::Text(r#"{"type":"heartbeat"}"#.to_owned())
    );

    // Outbound send works while inbound recv is pending, via boxed trait objects too.
    let mut boxed_sink: Box<dyn WsSink> = Box::new(sink);
    let mut boxed_stream: Box<dyn WsStream> = Box::new(stream);
    let mut pending_recv = boxed_stream.recv();
    assert_eq!(poll_once(&mut pending_recv, &waker_b), Poll::Pending);
    ready_now(boxed_sink.send(r#"{"type":"heartbeat"}"#.to_owned())).expect("send succeeds");
    assert_eq!(handle.take_sent_frames(), vec![r#"{"type":"heartbeat"}"#]);
    drop(pending_recv);

    // Client close records code/reason once, delivers Closed to stream, and rejects further sends.
    ready_now(boxed_sink.close(1000, "done".to_owned())).expect("close succeeds");
    ready_now(boxed_sink.close(1001, "ignored".to_owned())).expect("double close is idempotent");
    assert!(handle.is_closed());
    assert_eq!(handle.client_close(), Some((1000, "done".to_owned())));
    assert_eq!(ready_now(boxed_stream.recv()), WsEvent::Closed(None));
    assert_eq!(ready_now(boxed_stream.recv()), WsEvent::Closed(None));
    assert_eq!(
        ready_now(boxed_sink.send("late".to_owned()))
            .expect_err("send after close fails")
            .kind(),
        &ErrorKind::Disconnected
    );
}

#[test]
fn fake_ws_transport_supports_pending_handshakes_and_server_close() {
    let transport = FakeWsTransport::new();
    let host = HostAddr::parse("http://localhost:3000").expect("valid host");
    let req = WsConnectRequest::new(&host, None);

    let pending_cancel = transport.push_connect_pending();
    let waker = Arc::new(CountingWaker::default());
    let mut cancel_fut = transport.connect(req.clone());
    assert!(poll_once(&mut cancel_fut, &waker).is_pending());
    drop(cancel_fut);
    assert!(pending_cancel.is_cancelled());

    let pending_ok = transport.push_connect_pending();
    let mut connect_fut = transport.connect(req.clone());
    assert!(poll_once(&mut connect_fut, &waker).is_pending());
    assert_eq!(
        pending_ok.request().as_ref().map(WsConnectRequest::url),
        Some(req.url())
    );
    let handle = pending_ok.resolve_ok();
    assert_eq!(waker.wakes.load(Ordering::SeqCst), 1);
    let WsConnection {
        mut sink,
        mut stream,
    } = match poll_once(&mut connect_fut, &waker) {
        Poll::Ready(Ok(conn)) => conn,
        other => panic!("expected Ready(Ok), got {other:?}"),
    };
    drop(connect_fut);

    let mut recv_fut = stream.recv();
    let recv_waker = Arc::new(CountingWaker::default());
    assert_eq!(poll_once(&mut recv_fut, &recv_waker), Poll::Pending);

    let cause = ClientError::with_message(ErrorKind::Transport, "reset by peer");
    handle.close_from_server(Some(cause.clone()));
    handle.close_from_server(None);
    assert_eq!(recv_waker.wakes.load(Ordering::SeqCst), 1);
    assert_eq!(
        poll_once(&mut recv_fut, &recv_waker),
        Poll::Ready(WsEvent::Closed(Some(cause)))
    );
    drop(recv_fut);

    // Client close after server close does not record client_close as the initiator.
    ready_now(sink.close(1000, "after server".to_owned())).expect("close ok");
    assert!(handle.client_close().is_none());
    handle.push_server_text("ignored");
    assert_eq!(ready_now(stream.recv()), WsEvent::Closed(None));
    assert_eq!(
        ready_now(sink.send("after server close".to_owned()))
            .expect_err("send fails")
            .kind(),
        &ErrorKind::Disconnected
    );
}

#[test]
fn fake_clock_advances_time_wakes_due_timers_and_saturates_cleanly() {
    let clock = Arc::new(FakeClock::new(CoreClock {
        monotonic_ms: MonotonicMs(1_000),
        epoch_ms: EpochMs(1_700_000_000_000),
    }));

    ready_now(clock.sleep_until(MonotonicMs(999)));
    ready_now(clock.sleep_until(MonotonicMs(1_000)));
    assert_eq!(clock.pending_timers(), 0);

    let waker_a = Arc::new(CountingWaker::default());
    let waker_b = Arc::new(CountingWaker::default());
    let waker_same = Arc::new(CountingWaker::default());
    let mut early = clock.sleep_until(MonotonicMs(1_500));
    let mut same_deadline = clock.sleep_until(MonotonicMs(1_500));
    let mut late = clock.sleep_until(MonotonicMs(2_000));

    // Re-polling with a new waker replaces the old one.
    assert_eq!(poll_once(&mut early, &waker_a), Poll::Pending);
    assert_eq!(poll_once(&mut early, &waker_b), Poll::Pending);
    assert_eq!(poll_once(&mut same_deadline, &waker_same), Poll::Pending);
    assert_eq!(poll_once(&mut late, &waker_a), Poll::Pending);
    assert_eq!(clock.pending_timers(), 3);

    drop(late);
    assert_eq!(clock.pending_timers(), 2);

    // Changing wall-clock epoch does not fire monotonic timers.
    clock.set_epoch_ms(EpochMs(-100));
    assert_eq!(waker_b.wakes.load(Ordering::SeqCst), 0);

    clock.advance_ms(500);
    assert_eq!(waker_a.wakes.load(Ordering::SeqCst), 0);
    assert_eq!(waker_b.wakes.load(Ordering::SeqCst), 1);
    assert_eq!(waker_same.wakes.load(Ordering::SeqCst), 1);
    assert_eq!(poll_once(&mut early, &waker_b), Poll::Ready(()));
    assert_eq!(poll_once(&mut same_deadline, &waker_same), Poll::Ready(()));
    assert_eq!(clock.pending_timers(), 0);

    // Saturates cleanly at u64::MAX and i64::MAX even from negative EpochMs.
    clock.set_epoch_ms(EpochMs(-100));
    clock.advance_ms(u64::MAX);
    assert_eq!(clock.now().monotonic_ms, MonotonicMs(u64::MAX));
    assert_eq!(clock.now().epoch_ms, EpochMs(i64::MAX));
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn transport_fakes_and_futures_are_send_and_sync_on_native() {
    fn assert_send_sync<T: Send + Sync>() {}
    fn assert_send<T: Send>() {}
    fn assert_send_val<T: Send>(_: &T) {}

    assert_send_sync::<FakeHttpTransport>();
    assert_send_sync::<FakeWsTransport>();
    assert_send_sync::<FakeClock>();
    assert_send::<pie_client::transport::fake::FakeWsSink>();
    assert_send::<pie_client::transport::fake::FakeWsStream>();

    let http = FakeHttpTransport::new();
    let ws = FakeWsTransport::new();
    let clock = FakeClock::default();
    let host = HostAddr::parse("http://localhost:3000").expect("valid host");

    assert_send_val(&http.send(build_health_request(&host)));
    assert_send_val(&ws.connect(WsConnectRequest::new(&host, None)));
    assert_send_val(&clock.sleep_until(MonotonicMs(10)));

    let WsConnection {
        mut sink,
        mut stream,
    } = ready_now(ws.connect(WsConnectRequest::new(&host, None))).expect("connected");
    assert_send_val(&sink.send("hi".to_owned()));
    assert_send_val(&sink.close(1000, String::new()));
    assert_send_val(&stream.recv());
}

#[cfg(target_arch = "wasm32")]
#[test]
fn transport_traits_allow_non_send_rc_implementations_on_wasm32() {
    use std::cell::RefCell;
    use std::rc::Rc;

    use pie_client::http::HttpRequest;
    use pie_client::transport::BoxFuture;

    #[derive(Clone)]
    struct LocalTransport(Rc<RefCell<u32>>);

    struct LocalSink(Rc<RefCell<u32>>);
    struct LocalStream(Rc<RefCell<u32>>);

    impl HttpTransport for LocalTransport {
        fn send(&self, _request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
            let state = Rc::clone(&self.0);
            Box::pin(async move {
                *state.borrow_mut() += 1;
                Err(ClientError::new(ErrorKind::Transport))
            })
        }
    }

    impl WsSink for LocalSink {
        fn send(&mut self, _text: String) -> BoxFuture<'_, Result<(), ClientError>> {
            let state = Rc::clone(&self.0);
            Box::pin(async move {
                *state.borrow_mut() += 1;
                Ok(())
            })
        }

        fn close(&mut self, _code: u16, _reason: String) -> BoxFuture<'_, Result<(), ClientError>> {
            Box::pin(async { Ok(()) })
        }
    }

    impl WsStream for LocalStream {
        fn recv(&mut self) -> BoxFuture<'_, WsEvent> {
            let _ = &self.0;
            Box::pin(async { WsEvent::Closed(None) })
        }
    }

    impl WsTransport for LocalTransport {
        type Sink = LocalSink;
        type Stream = LocalStream;

        fn connect(
            &self,
            _request: WsConnectRequest,
        ) -> pie_client::transport::WsConnectFuture<'_, Self::Sink, Self::Stream> {
            let state = Rc::clone(&self.0);
            Box::pin(async move {
                Ok(WsConnection {
                    sink: LocalSink(Rc::clone(&state)),
                    stream: LocalStream(state),
                })
            })
        }
    }

    impl Clock for LocalTransport {
        fn now(&self) -> CoreClock {
            CoreClock::default()
        }

        fn sleep_until(&self, _deadline: MonotonicMs) -> BoxFuture<'_, ()> {
            Box::pin(async {})
        }
    }

    let local = Rc::new(LocalTransport(Rc::new(RefCell::new(0))));
    let host = HostAddr::parse("http://localhost:3000").expect("valid host");
    drop(HttpTransport::send(&local, build_health_request(&host)));
    drop(WsTransport::connect(
        &local,
        WsConnectRequest::new(&host, None),
    ));
    drop(Clock::sleep_until(&local, MonotonicMs(1)));
}
