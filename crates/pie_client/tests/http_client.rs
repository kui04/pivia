//! Integration tests for the async semantic [`HttpClient`].

#[cfg(target_arch = "wasm32")]
use std::cell::OnceCell as CellSlot;
use std::num::NonZeroU64;
use std::pin::Pin;
#[cfg(target_arch = "wasm32")]
use std::rc::Rc as Shared;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(not(target_arch = "wasm32"))]
use std::sync::{Arc as Shared, OnceLock as CellSlot};
use std::task::{Context, Poll, Wake, Waker};

use pie_client::http::{HttpClient, HttpMethod, HttpResponse};
use pie_client::transport::fake::FakeHttpTransport;
use pie_client::{AuthToken, ClientError, ErrorKind, HostAddr};
use pie_protocol::auth::AuthLoginRequest;
use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::session::{SessionBranchPosition, SessionBranchRequest, SessionTranscriptQuery};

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

fn json_ok(status: u16, body: &str) -> HttpResponse {
    HttpResponse {
        status,
        status_text: None,
        headers: vec![("Content-Type".to_owned(), "application/json".to_owned())],
        body: body.to_owned(),
    }
}

fn unauthorized_response(message: &str) -> HttpResponse {
    HttpResponse {
        status: 401,
        status_text: Some("Unauthorized".to_owned()),
        headers: vec![("Content-Type".to_owned(), "application/json".to_owned())],
        body: format!(r#"{{"message":"{message}"}}"#),
    }
}

fn assert_401<T: std::fmt::Debug>(poll: Poll<Result<T, ClientError>>) {
    match poll {
        Poll::Ready(Err(err)) => assert_eq!(
            err.kind(),
            &ErrorKind::HttpStatus {
                status: 401,
                retry_after_seconds: None,
            }
        ),
        other => panic!("expected Ready(Err(401)), got {other:?}"),
    }
}

fn host_a() -> HostAddr {
    HostAddr::parse("https://host-a.example/sub").expect("valid host A")
}

fn host_b() -> HostAddr {
    HostAddr::parse("https://host-b.example").expect("valid host B")
}

fn token(raw: &str) -> AuthToken {
    AuthToken::parse(raw).expect("valid token")
}

#[test]
fn public_endpoints_dispatch_and_decode_through_transport() {
    let transport = FakeHttpTransport::new();
    let client = HttpClient::builder(transport)
        .host(host_a())
        .token(token("tok_active"))
        .build();

    // 1. GET /api/health
    client.transport().push_ok(json_ok(
        200,
        r#"{"hostId":"host-1","status":"ok","version":"0.1.0"}"#,
    ));
    let health = ready_now(client.health()).expect("health ok");
    assert_eq!(health.host_id.as_str(), "host-1");
    assert_eq!(health.version, "0.1.0");

    // 2. GET /api/auth/status (explicit token only)
    client.transport().push_ok(json_ok(
        200,
        r#"{"authenticated":true,"authRequired":true}"#,
    ));
    let explicit_tok = token("tok_probe");
    let status = ready_now(client.auth_status(Some(&explicit_tok))).expect("auth status ok");
    assert!(status.authenticated);
    assert!(status.auth_required);

    // 3. POST /api/auth
    client.transport().push_ok(json_ok(
        200,
        r#"{"authenticated":true,"token":"tok_issued"}"#,
    ));
    let login = ready_now(client.login(&AuthLoginRequest {
        password: "secret-password".to_owned(),
    }))
    .expect("login ok");
    assert_eq!(login.token, "tok_issued");

    // 4. POST /api/auth/logout (active host + active token; does not clear active token)
    client
        .transport()
        .push_ok(json_ok(200, r#"{"authenticated":false}"#));
    let _logout = ready_now(client.logout()).expect("logout ok");
    assert!(client.token().is_some());

    let recorded = client.transport().take_requests();
    assert_eq!(recorded.len(), 4);

    assert_eq!(recorded[0].method, HttpMethod::Get);
    assert_eq!(recorded[0].url, "https://host-a.example/sub/api/health");
    assert!(recorded[0].bearer_token.is_none());

    assert_eq!(recorded[1].method, HttpMethod::Get);
    assert_eq!(
        recorded[1].url,
        "https://host-a.example/sub/api/auth/status"
    );
    assert_eq!(
        recorded[1]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_probe")
    );

    assert_eq!(recorded[2].method, HttpMethod::Post);
    assert_eq!(recorded[2].url, "https://host-a.example/sub/api/auth");
    assert!(recorded[2].bearer_token.is_none());

    assert_eq!(recorded[3].method, HttpMethod::Post);
    assert_eq!(
        recorded[3].url,
        "https://host-a.example/sub/api/auth/logout"
    );
    assert_eq!(
        recorded[3]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_active")
    );
}

#[test]
fn protected_endpoints_dispatch_and_decode_through_transport() {
    let transport = FakeHttpTransport::new();
    let client = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_active"))
        .build();

    // 5. GET /api/fs/directories
    transport.push_ok(json_ok(
        200,
        r#"{"directories":["src"],"parent":"/","path":"/repo","truncated":false}"#,
    ));
    let dirs = ready_now(client.list_directories(Some("/repo"))).expect("list directories ok");
    assert_eq!(dirs.path, "/repo");
    assert_eq!(dirs.directories, vec!["src".to_owned()]);

    // 6. GET /api/sessions/:id/transcript
    transport.push_ok(json_ok(
        200,
        r#"{"entries":{"data":[],"mode":"inline"},"entriesVersion":"v2","leafId":null,"mode":"full"}"#,
    ));
    let sid = SessionId::parse("sess-1").expect("valid session id");
    let query = SessionTranscriptQuery {
        entries_version: Some(SessionEntriesVersion::parse("v1").expect("valid version")),
        since: Some(SessionEntryId::parse("e1").expect("valid entry id")),
    };
    let transcript =
        ready_now(client.get_transcript(&sid, Some(&query))).expect("get transcript ok");
    assert_eq!(transcript.entries_version.as_str(), "v2");

    // 7. POST /api/sessions/:id/branch (strict 201 Created; 200 is a Protocol error)
    let branch_body = SessionBranchRequest {
        entry_id: Some(SessionEntryId::parse("e1").expect("valid entry id")),
        position: Some(SessionBranchPosition::At),
    };
    transport.push_ok(json_ok(
        200,
        r#"{"selectedText":null,"sessionId":"sess-2"}"#,
    ));
    assert_eq!(
        ready_now(client.branch_session(&sid, &branch_body))
            .expect_err("200 rejected for 201 endpoint")
            .kind(),
        &ErrorKind::Protocol
    );

    transport.push_ok(json_ok(
        201,
        r#"{"selectedText":"hi","sessionId":"sess-2"}"#,
    ));
    let branched = ready_now(client.branch_session(&sid, &branch_body)).expect("branch ok");
    assert_eq!(branched.session_id.as_str(), "sess-2");
    assert_eq!(branched.selected_text.as_deref(), Some("hi"));

    let recorded = transport.take_requests();
    assert_eq!(recorded.len(), 4);

    assert_eq!(recorded[0].method, HttpMethod::Get);
    assert_eq!(
        recorded[0].url,
        "https://host-a.example/sub/api/fs/directories?path=%2Frepo"
    );
    assert_eq!(
        recorded[0]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_active")
    );

    assert_eq!(recorded[1].method, HttpMethod::Get);
    assert_eq!(
        recorded[1].url,
        "https://host-a.example/sub/api/sessions/sess-1/transcript?entriesVersion=v1&since=e1"
    );
    assert_eq!(
        recorded[1]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_active")
    );

    assert_eq!(recorded[3].method, HttpMethod::Post);
    assert_eq!(
        recorded[3].url,
        "https://host-a.example/sub/api/sessions/sess-1/branch"
    );
    assert_eq!(
        recorded[3]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_active")
    );
}

#[test]
fn missing_active_host_returns_no_host_while_explicit_host_probes_succeed() {
    let transport = FakeHttpTransport::new();
    let client = HttpClient::new(transport.clone());

    assert_eq!(
        ready_now(client.health()).expect_err("no host").kind(),
        &ErrorKind::NoHost
    );
    assert_eq!(
        ready_now(client.list_directories(None))
            .expect_err("no host")
            .kind(),
        &ErrorKind::NoHost
    );
    assert!(transport.requests().is_empty());

    // All four `*_at` probes work without an active host configured.
    transport.push_ok(json_ok(
        200,
        r#"{"hostId":"probe-host","status":"ok","version":"0.2.0"}"#,
    ));
    let health = ready_now(client.health_at(&host_b())).expect("health_at succeeds");
    assert_eq!(health.host_id.as_str(), "probe-host");

    let probe_tok = token("tok_probe_b");
    transport.push_ok(json_ok(
        200,
        r#"{"authenticated":true,"authRequired":true}"#,
    ));
    let status =
        ready_now(client.auth_status_at(&host_b(), Some(&probe_tok))).expect("auth_status_at ok");
    assert!(status.authenticated);

    transport.push_ok(json_ok(
        200,
        r#"{"authenticated":true,"token":"tok_b_new"}"#,
    ));
    let login = ready_now(client.login_at(
        &host_b(),
        &AuthLoginRequest {
            password: "pw".to_owned(),
        },
    ))
    .expect("login_at ok");
    assert_eq!(login.token, "tok_b_new");

    transport.push_ok(json_ok(200, r#"{"authenticated":false}"#));
    let _logout = ready_now(client.logout_at(&host_b(), Some(&probe_tok))).expect("logout_at ok");

    let recorded = transport.take_requests();
    assert_eq!(recorded.len(), 4);
    assert_eq!(recorded[0].url, "https://host-b.example/api/health");
    assert!(recorded[0].bearer_token.is_none());
    assert_eq!(recorded[1].url, "https://host-b.example/api/auth/status");
    assert_eq!(
        recorded[1]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_probe_b")
    );
    assert_eq!(recorded[2].url, "https://host-b.example/api/auth");
    assert!(recorded[2].bearer_token.is_none());
    assert_eq!(recorded[3].url, "https://host-b.example/api/auth/logout");
    assert_eq!(
        recorded[3]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_probe_b")
    );
}

#[test]
fn public_endpoints_never_leak_active_token_implicitly_or_cross_host() {
    let transport = FakeHttpTransport::new();
    let client = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_secret_active"))
        .build();

    transport.push_ok(json_ok(
        200,
        r#"{"authenticated":false,"authRequired":true}"#,
    ));
    ready_now(client.auth_status(None)).expect("auth_status without token");

    transport.push_ok(json_ok(
        200,
        r#"{"authenticated":false,"authRequired":true}"#,
    ));
    ready_now(client.auth_status_at(&host_b(), None)).expect("auth_status_at without token");

    transport.push_ok(json_ok(200, r#"{"authenticated":true,"token":"tok_b"}"#));
    ready_now(client.login_at(
        &host_b(),
        &AuthLoginRequest {
            password: "pw".to_owned(),
        },
    ))
    .expect("login_at without active token");

    transport.push_ok(json_ok(200, r#"{"authenticated":false}"#));
    ready_now(client.logout_at(&host_b(), None)).expect("logout_at without token");

    let other_tok = token("tok_other_host");
    transport.push_ok(json_ok(200, r#"{"authenticated":false}"#));
    ready_now(client.logout_at(&host_b(), Some(&other_tok)))
        .expect("logout_at with explicit token");

    let recorded = transport.take_requests();
    assert_eq!(recorded.len(), 5);
    assert_eq!(
        recorded[0].url,
        "https://host-a.example/sub/api/auth/status"
    );
    assert!(recorded[0].bearer_token.is_none());
    assert_eq!(recorded[1].url, "https://host-b.example/api/auth/status");
    assert!(recorded[1].bearer_token.is_none());
    assert_eq!(recorded[2].url, "https://host-b.example/api/auth");
    assert!(recorded[2].bearer_token.is_none());
    assert_eq!(recorded[3].url, "https://host-b.example/api/auth/logout");
    assert!(recorded[3].bearer_token.is_none());
    assert_eq!(recorded[4].url, "https://host-b.example/api/auth/logout");
    assert_eq!(
        recorded[4]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_other_host")
    );
}

#[test]
fn clone_shares_dynamic_host_and_token_target() {
    let transport = FakeHttpTransport::new();
    let primary = HttpClient::new(transport.clone());
    let clone = primary.clone();

    primary.set_target(Some(host_a()), Some(token("tok_v1")));
    let (snap_host, snap_tok) = clone.target();
    assert_eq!(snap_host, Some(host_a()));
    assert_eq!(
        snap_tok.as_ref().map(AuthToken::expose_secret),
        Some("tok_v1")
    );
    assert_eq!(clone.host(), Some(host_a()));
    assert_eq!(
        clone.token().as_ref().map(AuthToken::expose_secret),
        Some("tok_v1")
    );

    clone.set_host(Some(host_b()));
    clone.set_token(Some(token("tok_v2")));

    transport.push_ok(json_ok(
        200,
        r#"{"directories":[],"parent":null,"path":"/","truncated":false}"#,
    ));
    ready_now(primary.list_directories(None)).expect("uses updated target");

    let recorded = transport.take_requests();
    assert_eq!(recorded[0].url, "https://host-b.example/api/fs/directories");
    assert_eq!(
        recorded[0]
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_v2")
    );
}

#[test]
fn public_401_and_non_401_errors_never_fire_unauthorized_hook() {
    let transport = FakeHttpTransport::new();
    let hits = Arc::new(AtomicUsize::new(0));
    let hook_hits = Arc::clone(&hits);
    let client = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_1"))
        .on_unauthorized(move || {
            hook_hits.fetch_add(1, Ordering::SeqCst);
        })
        .build();

    // Public endpoints (active and `*_at`) returning 401 never fire the hook.
    for _ in 0..5 {
        transport.push_ok(unauthorized_response("Invalid credentials."));
    }
    let login_req = AuthLoginRequest {
        password: "wrong".to_owned(),
    };
    assert_eq!(
        ready_now(client.login(&login_req))
            .expect_err("login 401")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
    assert_eq!(
        ready_now(client.login_at(&host_b(), &login_req))
            .expect_err("login_at 401")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
    assert_eq!(
        ready_now(client.health()).expect_err("health 401").kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
    assert_eq!(
        ready_now(client.auth_status(Some(&token("tok_1"))))
            .expect_err("auth_status 401")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
    assert_eq!(
        ready_now(client.logout()).expect_err("logout 401").kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
    assert!(client.token().is_some());
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // Non-401 errors on protected endpoints never fire the hook, and 429 keeps Retry-After.
    transport.push_ok(HttpResponse {
        status: 429,
        status_text: Some("Too Many Requests".to_owned()),
        headers: vec![("Retry-After".to_owned(), "17".to_owned())],
        body: r#"{"message":"Slow down"}"#.to_owned(),
    });
    let err_429 = ready_now(client.list_directories(None)).expect_err("429");
    assert_eq!(
        err_429.kind(),
        &ErrorKind::HttpStatus {
            status: 429,
            retry_after_seconds: NonZeroU64::new(17),
        }
    );
    assert_eq!(err_429.message(), "Slow down");

    transport.push_error(ClientError::new(ErrorKind::Transport));
    assert_eq!(
        ready_now(client.list_directories(None))
            .expect_err("transport error")
            .kind(),
        &ErrorKind::Transport
    );
    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

#[test]
fn protected_endpoints_fire_unauthorized_hook_on_401() {
    let transport = FakeHttpTransport::new();
    let hits = Arc::new(AtomicUsize::new(0));
    let hook_hits = Arc::clone(&hits);
    let client = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_1"))
        .on_unauthorized(move || {
            hook_hits.fetch_add(1, Ordering::SeqCst);
        })
        .build();

    // All three protected endpoints fire the hook on 401 (re-armed by set_token).
    let sid = SessionId::parse("sess-401").expect("valid id");
    let branch_req = SessionBranchRequest {
        entry_id: None,
        position: None,
    };

    transport.push_ok(unauthorized_response("Token expired."));
    let err_401 = ready_now(client.list_directories(None)).expect_err("401");
    assert_eq!(err_401.message(), "Token expired.");
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    client.set_token(Some(token("tok_2")));
    transport.push_ok(unauthorized_response("Expired transcript."));
    let _ = ready_now(client.get_transcript(&sid, None)).expect_err("transcript 401");
    assert_eq!(hits.load(Ordering::SeqCst), 2);

    client.set_token(None);
    transport.push_ok(unauthorized_response("Authentication required."));
    let _ = ready_now(client.branch_session(&sid, &branch_req)).expect_err("branch 401");
    assert_eq!(hits.load(Ordering::SeqCst), 3);

    // Protected 401 without a registered hook still returns the 401 error cleanly.
    let no_hook_client = HttpClient::builder(transport.clone())
        .host(host_a())
        .build();
    transport.push_ok(unauthorized_response("No hook."));
    assert_eq!(
        ready_now(no_hook_client.list_directories(None))
            .expect_err("no-hook 401")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
}

#[test]
fn in_flight_401_ignores_stale_token_rotation_clear_login_or_host_switch() {
    let transport = FakeHttpTransport::new();
    let hits = Arc::new(AtomicUsize::new(0));
    let hook_hits = Arc::clone(&hits);
    let client = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_old"))
        .on_unauthorized(move || {
            hook_hits.fetch_add(1, Ordering::SeqCst);
        })
        .build();
    let waker = Arc::new(CountingWaker::default());

    // Case 1: Token rotates to a different-length token while request is in flight.
    let resp_rotate = transport.push_pending_response();
    let mut fut_rotate = Box::pin(client.list_directories(None));
    assert!(poll_once(&mut fut_rotate, &waker).is_pending());
    client.set_token(Some(token("tok_much_longer_new")));
    resp_rotate.respond(Ok(unauthorized_response("Stale token.")));
    assert_401(poll_once(&mut fut_rotate, &waker));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // Case 2: Token is cleared while request is in flight.
    let resp_clear = transport.push_pending_response();
    let mut fut_clear = Box::pin(client.list_directories(None));
    assert!(poll_once(&mut fut_clear, &waker).is_pending());
    client.set_token(None);
    resp_clear.respond(Ok(unauthorized_response("Stale token.")));
    assert_401(poll_once(&mut fut_clear, &waker));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // Case 3: Request started unauthenticated (None), then user logs in before 401 arrives.
    let resp_login = transport.push_pending_response();
    let mut fut_login = Box::pin(client.list_directories(None));
    assert!(poll_once(&mut fut_login, &waker).is_pending());
    client.set_token(Some(token("tok_logged_in")));
    resp_login.respond(Ok(unauthorized_response("Unauthenticated.")));
    assert_401(poll_once(&mut fut_login, &waker));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // Case 4: Host switches while request is in flight (even if token stays identical).
    let resp_host = transport.push_pending_response();
    let mut fut_host = Box::pin(client.list_directories(None));
    assert!(poll_once(&mut fut_host, &waker).is_pending());
    client.set_host(Some(host_b()));
    resp_host.respond(Ok(unauthorized_response("Old host rejected.")));
    assert_401(poll_once(&mut fut_host, &waker));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // Case 5: Host is cleared to None while request is in flight.
    let resp_clear_host = transport.push_pending_response();
    let mut fut_clear_host = Box::pin(client.list_directories(None));
    assert!(poll_once(&mut fut_clear_host, &waker).is_pending());
    client.set_host(None);
    resp_clear_host.respond(Ok(unauthorized_response("Host cleared.")));
    assert_401(poll_once(&mut fut_clear_host, &waker));
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // Case 6: Dropping an in-flight request cancels it and never triggers the hook.
    client.set_host(Some(host_a()));
    let resp_cancel = transport.push_pending_response();
    let mut fut_cancel = Box::pin(client.list_directories(None));
    assert!(poll_once(&mut fut_cancel, &waker).is_pending());
    drop(fut_cancel);
    assert!(resp_cancel.is_cancelled());
    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

#[test]
fn concurrent_401_fires_at_most_once_per_epoch_and_supports_reentrant_clear() {
    let transport = FakeHttpTransport::new();
    let waker = Arc::new(CountingWaker::default());

    // Part A: Even when the hook does NOT mutate token synchronously, two concurrent 401s for the
    // same (host, token) epoch only fire once until the target is updated.
    let async_hits = Arc::new(AtomicUsize::new(0));
    let async_hook_hits = Arc::clone(&async_hits);
    let client_a = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_epoch1"))
        .on_unauthorized(move || {
            async_hook_hits.fetch_add(1, Ordering::SeqCst);
        })
        .build();

    let r1 = transport.push_pending_response();
    let r2 = transport.push_pending_response();
    let mut f1 = Box::pin(client_a.list_directories(Some("/1")));
    let mut f2 = Box::pin(client_a.list_directories(Some("/2")));
    assert!(poll_once(&mut f1, &waker).is_pending());
    assert!(poll_once(&mut f2, &waker).is_pending());
    r1.respond(Ok(unauthorized_response("Expired 1.")));
    r2.respond(Ok(unauthorized_response("Expired 2.")));
    assert_401(poll_once(&mut f1, &waker));
    assert_401(poll_once(&mut f2, &waker));
    assert_eq!(async_hits.load(Ordering::SeqCst), 1);

    // Part B: Re-entrant hook clearing the token inside on_unauthorized never deadlocks.
    let reentrant_hits = Arc::new(AtomicUsize::new(0));
    let client_slot: Shared<CellSlot<HttpClient<FakeHttpTransport>>> = Shared::new(CellSlot::new());
    let hook_hits = Arc::clone(&reentrant_hits);
    let hook_client = Shared::clone(&client_slot);
    let client_b = HttpClient::builder(transport.clone())
        .host(host_a())
        .token(token("tok_shared"))
        .on_unauthorized(move || {
            hook_hits.fetch_add(1, Ordering::SeqCst);
            if let Some(c) = hook_client.get() {
                c.set_token(None);
            }
        })
        .build();
    client_slot.set(client_b.clone()).expect("slot empty");

    let ra = transport.push_pending_response();
    let rb = transport.push_pending_response();
    let mut fa = Box::pin(client_b.list_directories(Some("/a")));
    let mut fb = Box::pin(client_b.list_directories(Some("/b")));
    assert!(poll_once(&mut fa, &waker).is_pending());
    assert!(poll_once(&mut fb, &waker).is_pending());
    ra.respond(Ok(unauthorized_response("Expired A.")));
    assert_401(poll_once(&mut fa, &waker));
    assert_eq!(reentrant_hits.load(Ordering::SeqCst), 1);
    assert!(client_b.token().is_none());

    rb.respond(Ok(unauthorized_response("Expired B.")));
    assert_401(poll_once(&mut fb, &waker));
    assert_eq!(reentrant_hits.load(Ordering::SeqCst), 1);
}

#[test]
fn debug_output_redacts_bearer_token() {
    let transport = FakeHttpTransport::new();
    let secret = "super_secret_token_999";
    let builder = HttpClient::builder(transport)
        .host(host_a())
        .token(token(secret))
        .on_unauthorized(|| {});

    let builder_debug = format!("{builder:?}");
    assert!(!builder_debug.contains(secret));
    assert!(builder_debug.contains("host-a.example"));
    assert!(builder_debug.contains("has_unauthorized_hook: true"));

    let client = builder.build();
    let client_debug = format!("{client:?}");
    assert!(!client_debug.contains(secret));
    assert!(client_debug.contains("host-a.example"));
    assert!(client_debug.contains("has_unauthorized_hook: true"));
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn http_client_and_futures_are_send_and_sync_on_native() {
    use pie_client::http::HttpClientBuilder;

    fn assert_send_sync<T: Send + Sync>() {}
    fn assert_send_future<F: Future + Send>(_: F) {}

    assert_send_sync::<HttpClientBuilder<FakeHttpTransport>>();
    assert_send_sync::<HttpClient<FakeHttpTransport>>();

    let host = host_a();
    let client = HttpClient::builder(FakeHttpTransport::new())
        .host(host.clone())
        .token(token("tok_send"))
        .on_unauthorized(|| {})
        .build();
    let sid = SessionId::parse("s1").expect("valid id");
    let login_req = AuthLoginRequest {
        password: "pw".to_owned(),
    };
    let branch_req = SessionBranchRequest {
        entry_id: None,
        position: None,
    };

    assert_send_future(client.health());
    assert_send_future(client.health_at(&host));
    assert_send_future(client.auth_status(None));
    assert_send_future(client.auth_status_at(&host, None));
    assert_send_future(client.login(&login_req));
    assert_send_future(client.login_at(&host, &login_req));
    assert_send_future(client.logout());
    assert_send_future(client.logout_at(&host, None));
    assert_send_future(client.list_directories(None));
    assert_send_future(client.get_transcript(&sid, None));
    assert_send_future(client.branch_session(&sid, &branch_req));
}

#[cfg(target_arch = "wasm32")]
#[test]
fn http_client_accepts_non_send_transport_and_hook_on_wasm32() {
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    use pie_client::http::HttpRequest;
    use pie_client::transport::{BoxFuture, HttpTransport};

    struct LocalHttpTransport {
        requests: Rc<RefCell<Vec<HttpRequest>>>,
    }

    impl HttpTransport for LocalHttpTransport {
        fn send(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, ClientError>> {
            let requests = Rc::clone(&self.requests);
            Box::pin(async move {
                requests.borrow_mut().push(request);
                Ok(unauthorized_response("Expired"))
            })
        }
    }

    let requests = Rc::new(RefCell::new(Vec::new()));
    let hits = Rc::new(Cell::new(0usize));
    let hook_hits = Rc::clone(&hits);
    let client = HttpClient::builder(Rc::new(LocalHttpTransport {
        requests: Rc::clone(&requests),
    }))
    .host(host_a())
    .token(token("tok_wasm"))
    .on_unauthorized(move || {
        hook_hits.set(hook_hits.get() + 1);
    })
    .build();

    let err = ready_now(client.list_directories(None)).expect_err("401");
    assert_eq!(
        err.kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );
    assert_eq!(requests.borrow().len(), 1);
    assert_eq!(hits.get(), 1);
}
