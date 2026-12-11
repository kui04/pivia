//! Async semantic HTTP client over [`HttpTransport`] and the sans-IO endpoint codecs.

use std::fmt;
#[cfg(target_arch = "wasm32")]
use std::rc::Rc as Shared;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::Arc as Shared;
use std::sync::{Mutex, MutexGuard};

use pie_protocol::auth::{
    AuthLoginRequest, AuthLoginResponse, AuthLogoutResponse, AuthStatusResponse,
};
use pie_protocol::fs::DirectoryListResponse;
use pie_protocol::health::HealthResponse;
use pie_protocol::ids::SessionId;
use pie_protocol::session::{
    SessionBranchRequest, SessionBranchResponse, SessionTranscript, SessionTranscriptQuery,
};

use crate::http::{
    HttpRequest, HttpResponse, build_auth_status_request, build_branch_session_request,
    build_get_transcript_request, build_health_request, build_list_directories_request,
    build_login_request, build_logout_request, decode_auth_status_response,
    decode_branch_session_response, decode_get_transcript_response, decode_health_response,
    decode_list_directories_response, decode_login_response, decode_logout_response,
};
use crate::transport::{HttpTransport, MaybeSend, MaybeSync};
use crate::{AuthToken, ClientError, ErrorKind, HostAddr};

#[cfg(not(target_arch = "wasm32"))]
type UnauthorizedHook = Box<dyn Fn() + Send + Sync + 'static>;

#[cfg(target_arch = "wasm32")]
type UnauthorizedHook = Box<dyn Fn() + 'static>;

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Compares two optional bearer tokens by their secret bytes.
fn tokens_equal(left: Option<&AuthToken>, right: Option<&AuthToken>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(a), Some(b)) => a.expose_secret().as_bytes() == b.expose_secret().as_bytes(),
        _ => false,
    }
}

#[derive(Default)]
struct ActiveTarget {
    host: Option<HostAddr>,
    token: Option<AuthToken>,
    /// Guards against concurrent `401` responses firing `on_unauthorized` more than once for the
    /// same `(host, token)` epoch; reset whenever the host or token is updated.
    unauthorized_notified: bool,
}

struct HttpClientInner<T> {
    transport: T,
    target: Mutex<ActiveTarget>,
    on_unauthorized: Option<UnauthorizedHook>,
}

/// Builder for [`HttpClient`] with optional initial host, bearer token, and `401` hook.
pub struct HttpClientBuilder<T> {
    transport: T,
    host: Option<HostAddr>,
    token: Option<AuthToken>,
    on_unauthorized: Option<UnauthorizedHook>,
}

impl<T> fmt::Debug for HttpClientBuilder<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpClientBuilder")
            .field("host", &self.host)
            .field("token", &self.token)
            .field("has_unauthorized_hook", &self.on_unauthorized.is_some())
            .finish_non_exhaustive()
    }
}

impl<T> HttpClientBuilder<T> {
    /// Sets the initial active server host.
    #[must_use]
    pub fn host(mut self, host: impl Into<Option<HostAddr>>) -> Self {
        self.host = host.into();
        self
    }

    /// Sets the initial active bearer token.
    #[must_use]
    pub fn token(mut self, token: impl Into<Option<AuthToken>>) -> Self {
        self.token = token.into();
        self
    }

    /// Registers a hook invoked when a protected endpoint returns `401` for the current target.
    ///
    /// The hook is never called for public endpoints (`health`, `auth_status`, `login`, `logout`)
    /// or when the active host or bearer token changed while the request was in flight. It fires
    /// at most once per `(host, token)` epoch until the target is updated, and runs outside the
    /// client's internal lock so it may safely call [`HttpClient::set_token`] or
    /// [`HttpClient::set_host`].
    #[must_use]
    pub fn on_unauthorized<F>(mut self, hook: F) -> Self
    where
        F: Fn() + MaybeSend + MaybeSync + 'static,
    {
        self.on_unauthorized = Some(Box::new(hook));
        self
    }

    /// Finalizes the [`HttpClient`].
    #[must_use]
    pub fn build(self) -> HttpClient<T> {
        HttpClient {
            inner: Shared::new(HttpClientInner {
                transport: self.transport,
                target: Mutex::new(ActiveTarget {
                    host: self.host,
                    token: self.token,
                    unauthorized_notified: false,
                }),
                on_unauthorized: self.on_unauthorized,
            }),
        }
    }
}

/// Async semantic HTTP client for all seven Pie protocol endpoints.
///
/// Cloning an [`HttpClient`] shares the same underlying transport, active host, bearer token, and
/// `401` unauthorized hook. Active-target methods snapshot `(host, token)` when their returned
/// future is first polled.
pub struct HttpClient<T> {
    inner: Shared<HttpClientInner<T>>,
}

impl<T> Clone for HttpClient<T> {
    fn clone(&self) -> Self {
        Self {
            inner: Shared::clone(&self.inner),
        }
    }
}

impl<T> fmt::Debug for HttpClient<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let target = lock_unpoisoned(&self.inner.target);
        f.debug_struct("HttpClient")
            .field("host", &target.host)
            .field("token", &target.token)
            .field(
                "has_unauthorized_hook",
                &self.inner.on_unauthorized.is_some(),
            )
            .finish_non_exhaustive()
    }
}

impl<T: HttpTransport> HttpClient<T> {
    /// Creates an [`HttpClient`] with no initial host, token, or unauthorized hook.
    #[must_use]
    pub fn new(transport: T) -> Self {
        Self::builder(transport).build()
    }

    /// Starts configuring an [`HttpClient`] with optional host, token, and unauthorized hook.
    #[must_use]
    pub fn builder(transport: T) -> HttpClientBuilder<T> {
        HttpClientBuilder {
            transport,
            host: None,
            token: None,
            on_unauthorized: None,
        }
    }

    /// Calls `GET /api/health` against the active host.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn health(&self) -> Result<HealthResponse, ClientError> {
        let host = self.active_host()?;
        self.health_at(&host).await
    }

    /// Calls `GET /api/health` against an explicit candidate `host` without sending any token.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or [`ErrorKind::Protocol`].
    pub async fn health_at(&self, host: &HostAddr) -> Result<HealthResponse, ClientError> {
        self.send_public(build_health_request(host), decode_health_response)
            .await
    }

    /// Calls `GET /api/auth/status` against the active host, sending `token` only when passed.
    ///
    /// Like the web client, this public endpoint never attaches the ambient active token
    /// implicitly; pass an explicit token (for example from [`Self::target`]) when probing the
    /// active session.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn auth_status(
        &self,
        token: Option<&AuthToken>,
    ) -> Result<AuthStatusResponse, ClientError> {
        let host = self.active_host()?;
        self.auth_status_at(&host, token).await
    }

    /// Calls `GET /api/auth/status` against an explicit `host`, sending `token` only when passed.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or [`ErrorKind::Protocol`].
    pub async fn auth_status_at(
        &self,
        host: &HostAddr,
        token: Option<&AuthToken>,
    ) -> Result<AuthStatusResponse, ClientError> {
        self.send_public(
            build_auth_status_request(host, token),
            decode_auth_status_response,
        )
        .await
    }

    /// Calls `POST /api/auth` against the active host.
    ///
    /// A `401` response (invalid password) never invokes the `on_unauthorized` hook.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn login(&self, body: &AuthLoginRequest) -> Result<AuthLoginResponse, ClientError> {
        let host = self.active_host()?;
        self.login_at(&host, body).await
    }

    /// Calls `POST /api/auth` against an explicit candidate `host`.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or [`ErrorKind::Protocol`].
    pub async fn login_at(
        &self,
        host: &HostAddr,
        body: &AuthLoginRequest,
    ) -> Result<AuthLoginResponse, ClientError> {
        self.send_public(build_login_request(host, body), decode_login_response)
            .await
    }

    /// Calls `POST /api/auth/logout` against the active host using the active bearer token.
    ///
    /// Because logout is a public endpoint, a `401` response never invokes the `on_unauthorized`
    /// hook, and the active token is not cleared automatically.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn logout(&self) -> Result<AuthLogoutResponse, ClientError> {
        let (host, token) = self.active_target()?;
        self.logout_at(&host, token.as_ref()).await
    }

    /// Calls `POST /api/auth/logout` against an explicit `host`, sending `token` only when passed.
    ///
    /// Never leaks the active host's bearer token to `host`.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or [`ErrorKind::Protocol`].
    pub async fn logout_at(
        &self,
        host: &HostAddr,
        token: Option<&AuthToken>,
    ) -> Result<AuthLogoutResponse, ClientError> {
        self.send_public(build_logout_request(host, token), decode_logout_response)
            .await
    }

    /// Calls `GET /api/fs/directories` against the active host with the active bearer token.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn list_directories(
        &self,
        path: Option<&str>,
    ) -> Result<DirectoryListResponse, ClientError> {
        self.send_protected(
            |host, token| build_list_directories_request(host, token, path),
            decode_list_directories_response,
        )
        .await
    }

    /// Calls `GET /api/sessions/:id/transcript` against the active host with the active token.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn get_transcript(
        &self,
        session_id: &SessionId,
        query: Option<&SessionTranscriptQuery>,
    ) -> Result<SessionTranscript, ClientError> {
        self.send_protected(
            |host, token| build_get_transcript_request(host, token, session_id, query),
            decode_get_transcript_response,
        )
        .await
    }

    /// Calls `POST /api/sessions/:id/branch` against the active host with the active bearer token.
    ///
    /// # Errors
    ///
    /// Returns [`ErrorKind::NoHost`], [`ErrorKind::Transport`], [`ErrorKind::HttpStatus`], or
    /// [`ErrorKind::Protocol`].
    pub async fn branch_session(
        &self,
        session_id: &SessionId,
        body: &SessionBranchRequest,
    ) -> Result<SessionBranchResponse, ClientError> {
        self.send_protected(
            |host, token| build_branch_session_request(host, token, session_id, body),
            decode_branch_session_response,
        )
        .await
    }

    async fn send_public<R>(
        &self,
        request: HttpRequest,
        decode: impl FnOnce(&HttpResponse) -> Result<R, ClientError>,
    ) -> Result<R, ClientError> {
        let response = self.inner.transport.send(request).await?;
        decode(&response)
    }

    async fn send_protected<R>(
        &self,
        build: impl FnOnce(&HostAddr, Option<&AuthToken>) -> HttpRequest,
        decode: impl FnOnce(&HttpResponse) -> Result<R, ClientError>,
    ) -> Result<R, ClientError> {
        let (host, token) = self.active_target()?;
        let request = build(&host, token.as_ref());
        let response = self.inner.transport.send(request).await?;
        if response.status == 401 {
            let _ = self.notify_unauthorized_if_active(&host, token.as_ref());
        }
        decode(&response)
    }

    fn active_host(&self) -> Result<HostAddr, ClientError> {
        lock_unpoisoned(&self.inner.target)
            .host
            .clone()
            .ok_or_else(|| ClientError::new(ErrorKind::NoHost))
    }

    fn active_target(&self) -> Result<(HostAddr, Option<AuthToken>), ClientError> {
        let target = lock_unpoisoned(&self.inner.target);
        let host = target
            .host
            .clone()
            .ok_or_else(|| ClientError::new(ErrorKind::NoHost))?;
        Ok((host, target.token.clone()))
    }
}

impl<T> HttpClient<T> {
    /// Returns a reference to the underlying HTTP transport.
    #[must_use]
    pub fn transport(&self) -> &T {
        &self.inner.transport
    }

    /// Returns the currently configured active host, if any.
    #[must_use]
    pub fn host(&self) -> Option<HostAddr> {
        lock_unpoisoned(&self.inner.target).host.clone()
    }

    /// Updates or clears the active host used by subsequent requests.
    pub fn set_host(&self, host: Option<HostAddr>) {
        let mut target = lock_unpoisoned(&self.inner.target);
        target.host = host;
        target.unauthorized_notified = false;
    }

    /// Returns the currently configured active bearer token, if any.
    #[must_use]
    pub fn token(&self) -> Option<AuthToken> {
        lock_unpoisoned(&self.inner.target).token.clone()
    }

    /// Rotates or clears the active bearer token used by subsequent protected requests.
    pub fn set_token(&self, token: Option<AuthToken>) {
        let mut target = lock_unpoisoned(&self.inner.target);
        target.token = token;
        target.unauthorized_notified = false;
    }

    /// Atomically snapshots both the active host and active bearer token.
    #[must_use]
    pub fn target(&self) -> (Option<HostAddr>, Option<AuthToken>) {
        let target = lock_unpoisoned(&self.inner.target);
        (target.host.clone(), target.token.clone())
    }

    /// Atomically replaces both the active host and active bearer token.
    ///
    /// Prefer this over separate [`Self::set_host`] and [`Self::set_token`] calls when switching
    /// servers so concurrent requests never pair the new host with the previous host's token.
    pub fn set_target(&self, host: Option<HostAddr>, token: Option<AuthToken>) {
        let mut target = lock_unpoisoned(&self.inner.target);
        target.host = host;
        target.token = token;
        target.unauthorized_notified = false;
    }

    /// Invokes the `on_unauthorized` hook if `(used_host, used_token)` is still the active target
    /// and has not yet been notified for this target epoch.
    ///
    /// Returns `true` when this call claimed the notification for the current `(host, token)`
    /// epoch (even if no hook callback is registered), and `false` when the target has changed or
    /// was already notified.
    pub(crate) fn notify_unauthorized_if_active(
        &self,
        used_host: &HostAddr,
        used_token: Option<&AuthToken>,
    ) -> bool {
        let should_notify = {
            let mut target = lock_unpoisoned(&self.inner.target);
            if !target.unauthorized_notified
                && target.host.as_ref() == Some(used_host)
                && tokens_equal(target.token.as_ref(), used_token)
            {
                target.unauthorized_notified = true;
                true
            } else {
                false
            }
        };
        if should_notify && let Some(hook) = &self.inner.on_unauthorized {
            hook();
        }
        should_notify
    }
}

#[cfg(test)]
mod tests {
    use super::tokens_equal;
    use crate::AuthToken;

    #[test]
    fn tokens_equal_handles_none_different_lengths_and_byte_diffs() {
        let short = AuthToken::parse("tok").expect("valid");
        let base = AuthToken::parse("tok_123").expect("valid");
        let same = AuthToken::parse("tok_123").expect("valid");
        let diff_byte = AuthToken::parse("tok_124").expect("valid");
        let longer = AuthToken::parse("tok_1234").expect("valid");

        assert!(tokens_equal(None, None));
        assert!(!tokens_equal(Some(&base), None));
        assert!(!tokens_equal(None, Some(&base)));
        assert!(tokens_equal(Some(&base), Some(&same)));
        assert!(!tokens_equal(Some(&base), Some(&diff_byte)));
        assert!(!tokens_equal(Some(&base), Some(&short)));
        assert!(!tokens_equal(Some(&base), Some(&longer)));
    }
}
