#![cfg(not(target_arch = "wasm32"))]

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use async_io::{Timer, block_on};
use futures_util::future::{Either, select};
use pie_client::engine::ws::ConnectionState;
use pie_client::transport::native::{NativeClock, NativeHttpTransport, NativeWsTransport};
use pie_client::{AuthToken, ClientEvent, ClientEvents, ErrorKind, HostAddr, PieClient};
use pie_protocol::auth::AuthLoginRequest;
use pie_protocol::health::HealthStatus;
use serde_json::Value;

static NEXT_TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct LiveServer {
    host: HostAddr,
    password: Option<String>,
    session_dir: PathBuf,
    child: Child,
    stderr_thread: Option<JoinHandle<()>>,
}

impl LiveServer {
    fn start(auth: bool) -> Self {
        let seq = NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let session_dir =
            std::env::temp_dir().join(format!("pie-client-live-{}-{seq}", std::process::id()));
        fs::create_dir_all(&session_dir).expect("create isolated session dir");

        let workspace_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(Path::parent)
            .expect("resolve workspace root");
        let cli_path = workspace_root.join("packages/server/src/cli/index.ts");

        let mut cmd = Command::new("node");
        cmd.current_dir(workspace_root)
            .arg("--conditions=@pie/source")
            .arg(cli_path)
            .args([
                "serve",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--log-level",
                "info",
            ])
            .env("PI_CODING_AGENT_SESSION_DIR", &session_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if !auth {
            cmd.arg("--no-auth");
        }

        let mut child = cmd.spawn().expect("spawn live @pie/server process");
        let stderr = child.stderr.take().expect("capture server stderr");

        let (ready_tx, ready_rx) = mpsc::channel();
        let stderr_thread = thread::spawn(move || {
            let reader = BufReader::new(stderr);
            let mut password: Option<String> = None;
            let mut sent_ready = false;

            for line in reader.lines() {
                let Ok(line) = line else {
                    break;
                };
                if let Some(pw) = line.strip_prefix("pie: login password: ") {
                    password = Some(pw.trim().to_owned());
                    continue;
                }
                if !sent_ready
                    && let Ok(json) = serde_json::from_str::<Value>(&line)
                    && json.get("msg").and_then(Value::as_str) == Some("pie server listening")
                    && let Some(addr) = json.get("address").and_then(Value::as_str)
                {
                    let host: HostAddr = addr.parse().expect("parse server listening address");
                    let _ = ready_tx.send((host, password.clone()));
                    sent_ready = true;
                }
            }
        });

        let (host, password) = ready_rx
            .recv_timeout(Duration::from_secs(15))
            .expect("live @pie/server did not become ready within 15s");
        if auth {
            assert!(
                password.is_some(),
                "expected generated password when server auth is enabled"
            );
        }

        Self {
            host,
            password,
            session_dir,
            child,
            stderr_thread: Some(stderr_thread),
        }
    }

    fn host(&self) -> HostAddr {
        self.host.clone()
    }

    fn password(&self) -> &str {
        self.password
            .as_deref()
            .expect("server started with generated auth password")
    }

    fn session_dir(&self) -> &Path {
        &self.session_dir
    }
}

impl Drop for LiveServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(handle) = self.stderr_thread.take() {
            let _ = handle.join();
        }
        let _ = fs::remove_dir_all(&self.session_dir);
    }
}

async fn wait_for_event(
    events: &mut ClientEvents,
    mut predicate: impl FnMut(&ClientEvent) -> bool,
    description: &str,
) -> ClientEvent {
    let mut seen = Vec::new();
    let deadline = pin!(Timer::after(Duration::from_secs(10)));
    let mut deadline = deadline;

    loop {
        let next_ev = pin!(events.next());
        match select(next_ev, deadline).await {
            Either::Left((Some(event), remaining_timer)) => {
                if predicate(&event) {
                    return event;
                }
                seen.push(event);
                deadline = remaining_timer;
            }
            Either::Left((None, _)) => {
                panic!("event stream closed before `{description}`; seen: {seen:?}");
            }
            Either::Right((_, _)) => {
                panic!("timed out waiting for `{description}`; seen: {seen:?}");
            }
        }
    }
}

async fn wait_for_open_and_catalog(events: &mut ClientEvents) {
    wait_for_event(
        events,
        |ev| matches!(ev, ClientEvent::ConnectionChanged(ConnectionState::Open)),
        "ws connection open",
    )
    .await;
    wait_for_event(
        events,
        |ev| matches!(ev, ClientEvent::CatalogChanged),
        "initial catalog snapshot",
    )
    .await;
}

fn spawn_driver(
    driver: pie_client::PieDriver<NativeHttpTransport, NativeWsTransport, NativeClock>,
) -> JoinHandle<()> {
    thread::spawn(move || block_on(driver.run()))
}

#[test]
fn live_server_auth_flow_and_ws_catalog() {
    let server = LiveServer::start(true);
    let unauthorized_hits = Arc::new(AtomicUsize::new(0));
    let unauthorized_hook = Arc::clone(&unauthorized_hits);

    let (client, mut events, driver) = PieClient::builder(
        NativeHttpTransport::new(),
        NativeWsTransport::new(),
        NativeClock::new(),
    )
    .host(server.host())
    .on_unauthorized(move || {
        unauthorized_hook.fetch_add(1, Ordering::Relaxed);
    })
    .build();

    let driver_handle = spawn_driver(driver);

    block_on(async {
        let health = client.http().health().await.expect("GET /api/health");
        assert_eq!(health.status, HealthStatus::Ok);

        let status = client
            .http()
            .auth_status(None)
            .await
            .expect("GET /api/auth/status without token");
        assert!(status.auth_required);
        assert!(!status.authenticated);

        let wrong_login = client
            .http()
            .login(&AuthLoginRequest {
                password: "definitely-wrong-password".to_owned(),
            })
            .await
            .expect_err("wrong password must fail");
        let unauthorized = ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        };
        assert_eq!(wrong_login.kind(), &unauthorized);

        let unauth_dirs = client
            .http()
            .list_directories(None)
            .await
            .expect_err("unauthenticated /api/fs/dirs must return 401");
        assert_eq!(unauth_dirs.kind(), &unauthorized);
        assert_eq!(unauthorized_hits.load(Ordering::Relaxed), 1);

        let login = client
            .http()
            .login(&AuthLoginRequest {
                password: server.password().to_owned(),
            })
            .await
            .expect("login with generated password");
        let token = AuthToken::parse(login.token).expect("valid auth token");
        client.set_token(Some(token.clone()));

        let status = client
            .http()
            .auth_status(Some(&token))
            .await
            .expect("auth status after login");
        assert!(status.auth_required && status.authenticated);

        let dirs = client
            .http()
            .list_directories(None)
            .await
            .expect("GET /api/fs/dirs after login");
        assert_ne!(dirs.path, "");

        client.connect();
        wait_for_open_and_catalog(&mut events).await;
        assert!(client.catalog().updated_at_ms().is_some());

        client.http().logout().await.expect("POST /api/auth/logout");
        let after_logout = client
            .http()
            .list_directories(None)
            .await
            .expect_err("token revoked after logout");
        assert_eq!(after_logout.kind(), &unauthorized);
        assert!(unauthorized_hits.load(Ordering::Relaxed) >= 2);

        client.disconnect();
        wait_for_event(
            &mut events,
            |ev| matches!(ev, ClientEvent::ConnectionChanged(ConnectionState::Closed)),
            "ws connection closed after disconnect",
        )
        .await;
    });

    client.close();
    driver_handle.join().expect("driver exits cleanly");
}

#[test]
fn live_server_ws_handshake_rejected_triggers_auth_expired() {
    let server = LiveServer::start(true);
    let unauthorized_hits = Arc::new(AtomicUsize::new(0));
    let unauthorized_hook = Arc::clone(&unauthorized_hits);

    let (client, mut events, driver) = PieClient::builder(
        NativeHttpTransport::new(),
        NativeWsTransport::new(),
        NativeClock::new(),
    )
    .host(server.host())
    .token(AuthToken::parse("invalid-token").expect("valid token format"))
    .on_unauthorized(move || {
        unauthorized_hook.fetch_add(1, Ordering::Relaxed);
    })
    .build();

    let driver_handle = spawn_driver(driver);

    block_on(async {
        client.connect();
        wait_for_event(
            &mut events,
            |ev| matches!(ev, ClientEvent::HandshakeFailed),
            "ws handshake failed",
        )
        .await;
        wait_for_event(
            &mut events,
            |ev| matches!(ev, ClientEvent::AuthExpired),
            "post-handshake auth expired probe",
        )
        .await;
        assert!(unauthorized_hits.load(Ordering::Relaxed) >= 1);
    });

    client.close();
    driver_handle.join().expect("driver exits cleanly");
}

#[test]
fn live_server_no_auth_session_create_transcript_and_detach() {
    let server = LiveServer::start(false);
    let (client, mut events, driver) = PieClient::builder(
        NativeHttpTransport::new(),
        NativeWsTransport::new(),
        NativeClock::new(),
    )
    .host(server.host())
    .build();

    let driver_handle = spawn_driver(driver);

    block_on(async {
        let status = client
            .http()
            .auth_status(None)
            .await
            .expect("GET /api/auth/status with --no-auth");
        assert!(!status.auth_required);
        assert!(status.authenticated);

        client.connect();
        wait_for_open_and_catalog(&mut events).await;

        let snapshot = client
            .create_session(server.session_dir().to_string_lossy().into_owned())
            .await
            .expect("session:create succeeds");
        assert_eq!(client.attached(), Some(snapshot.session_id.clone()));

        let transcript = client
            .http()
            .get_transcript(&snapshot.session_id, None)
            .await
            .expect("GET session transcript");
        assert_ne!(transcript.entries_version.as_ref(), "");

        client.detach_session();
        client.disconnect();
        wait_for_event(
            &mut events,
            |ev| matches!(ev, ClientEvent::ConnectionChanged(ConnectionState::Closed)),
            "ws connection closed",
        )
        .await;
    });

    client.close();
    driver_handle.join().expect("driver exits cleanly");
}
