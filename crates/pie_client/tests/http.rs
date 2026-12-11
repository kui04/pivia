use std::num::NonZeroU64;

use pie_client::http::{
    HttpMethod, HttpRequest, HttpResponse, build_auth_status_request, build_branch_session_request,
    build_get_transcript_request, build_health_request, build_list_directories_request,
    build_login_request, build_logout_request, decode_auth_status_response,
    decode_branch_session_response, decode_error_response, decode_get_transcript_response,
    decode_health_response, decode_json_response, decode_list_directories_response,
    decode_login_response, decode_logout_response, parse_error_message, parse_retry_after_seconds,
};
use pie_client::{AuthToken, ErrorKind, HostAddr};
use pie_protocol::auth::AuthLoginRequest;
use pie_protocol::health::HealthResponse;
use pie_protocol::ids::{SessionEntriesVersion, SessionEntryId, SessionId};
use pie_protocol::session::{
    SessionBranchPosition, SessionBranchRequest, SessionTranscriptMode, SessionTranscriptQuery,
};

fn response(status: u16, body: &str) -> HttpResponse {
    HttpResponse {
        status,
        status_text: None,
        headers: Vec::new(),
        body: body.to_owned(),
    }
}

fn host(raw: &str) -> HostAddr {
    HostAddr::parse(raw).expect("host")
}

fn token(raw: &str) -> AuthToken {
    AuthToken::parse(raw).expect("token")
}

#[test]
fn request_and_response_debug_redact_secrets_and_bodies() {
    let secret = token("secret-token-123");
    let request = HttpRequest {
        method: HttpMethod::Post,
        url: "https://example.com/api/auth".to_owned(),
        headers: vec![
            ("Accept".to_owned(), "application/json".to_owned()),
            ("Authorization".to_owned(), "Bearer leaked-hdr".to_owned()),
        ],
        bearer_token: Some(secret),
        body: Some(r#"{"password":"super-secret-password"}"#.to_owned()),
    };
    let debug = format!("{request:?}");
    assert!(debug.contains("REDACTED"), "{debug}");
    assert!(!debug.contains("secret-token-123"), "{debug}");
    assert!(!debug.contains("leaked-hdr"), "{debug}");
    assert!(!debug.contains("super-secret-password"), "{debug}");

    let res = HttpResponse {
        status: 200,
        status_text: Some("OK".to_owned()),
        headers: vec![("Set-Cookie".to_owned(), "sid=secret-cookie".to_owned())],
        body: r#"{"token":"issued-secret-token"}"#.to_owned(),
    };
    let res_debug = format!("{res:?}");
    assert!(res_debug.contains("REDACTED"), "{res_debug}");
    assert!(!res_debug.contains("secret-cookie"), "{res_debug}");
    assert!(!res_debug.contains("issued-secret-token"), "{res_debug}");
}

#[test]
fn response_helpers_check_2xx_and_case_insensitive_headers() {
    let res = HttpResponse {
        status: 204,
        status_text: Some("No Content".to_owned()),
        headers: vec![("Retry-After".to_owned(), "15".to_owned())],
        body: String::new(),
    };
    assert!(res.is_success());
    assert_eq!(res.header("retry-after"), Some("15"));
    assert_eq!(res.header("RETRY-AFTER"), Some("15"));
    assert_eq!(res.header("X-Missing"), None);

    assert!(!response(199, "").is_success());
    assert!(!response(300, "").is_success());
}

#[test]
fn retry_after_parses_single_positive_whole_seconds_only() {
    let mut res = response(429, "");
    res.headers
        .push(("retry-after".to_owned(), "  45 ".to_owned()));
    assert_eq!(parse_retry_after_seconds(&res), NonZeroU64::new(45));

    // Duplicate Retry-After headers are rejected.
    res.headers
        .push(("Retry-After".to_owned(), "30".to_owned()));
    assert_eq!(parse_retry_after_seconds(&res), None);

    for invalid in ["0", "-5", "12.5", "Wed, 21 Oct 2026 07:28:00 GMT", ""] {
        let mut bad = response(429, "");
        bad.headers
            .push(("Retry-After".to_owned(), invalid.to_owned()));
        assert_eq!(parse_retry_after_seconds(&bad), None, "{invalid}");
    }
}

#[test]
fn error_message_prefers_protocol_envelope_then_status_text_then_status_code() {
    let protocol_err = response(401, r#"{"message":"Invalid password"}"#);
    assert_eq!(parse_error_message(&protocol_err), "Invalid password");

    let mut blank_msg = response(502, r#"{"message":"   "}"#);
    blank_msg.status_text = Some("Bad Gateway".to_owned());
    assert_eq!(parse_error_message(&blank_msg), "Bad Gateway");

    let mut non_json = response(502, "<html>bad gateway</html>");
    non_json.status_text = Some("Bad Gateway".to_owned());
    assert_eq!(parse_error_message(&non_json), "Bad Gateway");

    let mut blank_status = response(500, "");
    blank_status.status_text = Some("   ".to_owned());
    assert_eq!(
        parse_error_message(&blank_status),
        "HTTP request failed with status 500."
    );
}

#[test]
fn decode_error_response_attaches_retry_after_only_for_429() {
    let mut too_many = response(429, r#"{"message":"Slow down"}"#);
    too_many
        .headers
        .push(("Retry-After".to_owned(), "60".to_owned()));
    let error = decode_error_response(&too_many);
    assert_eq!(error.message(), "Slow down");
    assert_eq!(
        error.kind(),
        &ErrorKind::HttpStatus {
            status: 429,
            retry_after_seconds: NonZeroU64::new(60),
        }
    );

    let mut unavailable = response(503, r#"{"message":"Busy"}"#);
    unavailable
        .headers
        .push(("Retry-After".to_owned(), "60".to_owned()));
    let error = decode_error_response(&unavailable);
    assert_eq!(
        error.kind(),
        &ErrorKind::HttpStatus {
            status: 503,
            retry_after_seconds: None,
        }
    );
}

#[test]
fn decode_json_response_validates_expected_status_and_schema() {
    let ok = response(
        200,
        r#"{"hostId":"host-1","status":"ok","version":"0.1.0"}"#,
    );
    let health: HealthResponse =
        decode_json_response(HttpMethod::Get, "/api/health", 200, &ok).expect("valid health");
    assert_eq!(health.host_id.as_str(), "host-1");

    // An unexpected 2xx status is rejected as a protocol mismatch.
    let wrong_2xx = response(
        201,
        r#"{"hostId":"host-1","status":"ok","version":"0.1.0"}"#,
    );
    let err =
        decode_json_response::<HealthResponse>(HttpMethod::Get, "/api/health", 200, &wrong_2xx)
            .expect_err("unexpected 2xx status");
    assert_eq!(err.kind(), &ErrorKind::Protocol);

    let bad_body = response(200, r#"{"unexpected":true}"#);
    let err =
        decode_json_response::<HealthResponse>(HttpMethod::Get, "/api/health", 200, &bad_body)
            .expect_err("protocol mismatch");
    assert_eq!(err.kind(), &ErrorKind::Protocol);
    assert_eq!(
        err.message(),
        "GET /api/health returned a response that does not match the Pie protocol."
    );

    let failed = response(500, r#"{"message":"boom"}"#);
    let err = decode_json_response::<HealthResponse>(HttpMethod::Get, "/api/health", 200, &failed)
        .expect_err("http status error");
    assert_eq!(
        err.kind(),
        &ErrorKind::HttpStatus {
            status: 500,
            retry_after_seconds: None,
        }
    );
    assert_eq!(err.message(), "boom");
}

#[test]
fn health_and_auth_endpoints_build_and_decode() {
    let base = host("https://pie.example.com/sub/");
    let tok = token("tok_123");

    let health_req = build_health_request(&base);
    assert_eq!(health_req.method, HttpMethod::Get);
    assert_eq!(health_req.url, "https://pie.example.com/sub/api/health");
    assert!(health_req.bearer_token.is_none());
    assert!(health_req.body.is_none());
    assert_eq!(
        health_req.headers,
        vec![("Accept".to_owned(), "application/json".to_owned())]
    );
    let health = decode_health_response(&response(
        200,
        r#"{"hostId":"host-1","status":"ok","version":"0.1.0"}"#,
    ))
    .expect("health");
    assert_eq!(health.version, "0.1.0");

    let status_anon = build_auth_status_request(&base, None);
    assert_eq!(status_anon.method, HttpMethod::Get);
    assert_eq!(
        status_anon.url,
        "https://pie.example.com/sub/api/auth/status"
    );
    assert!(status_anon.bearer_token.is_none());
    assert!(status_anon.body.is_none());
    assert_eq!(
        status_anon.headers,
        vec![("Accept".to_owned(), "application/json".to_owned())]
    );

    let status_req = build_auth_status_request(&base, Some(&tok));
    assert_eq!(
        status_req
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_123")
    );
    let status = decode_auth_status_response(&response(
        200,
        r#"{"authenticated":true,"authRequired":true}"#,
    ))
    .expect("auth status");
    assert!(status.authenticated);
    assert!(status.auth_required);

    let login_req = build_login_request(
        &base,
        &AuthLoginRequest {
            password: "pw".to_owned(),
        },
    );
    assert_eq!(login_req.method, HttpMethod::Post);
    assert_eq!(login_req.url, "https://pie.example.com/sub/api/auth");
    assert!(login_req.bearer_token.is_none());
    assert_eq!(login_req.body.as_deref(), Some(r#"{"password":"pw"}"#));
    assert_eq!(
        login_req.headers,
        vec![
            ("Accept".to_owned(), "application/json".to_owned()),
            ("Content-Type".to_owned(), "application/json".to_owned()),
        ]
    );
    let login = decode_login_response(&response(
        200,
        r#"{"authenticated":true,"token":"tok_456"}"#,
    ))
    .expect("login");
    assert_eq!(login.token, "tok_456");

    let logout_anon = build_logout_request(&base, None);
    assert_eq!(logout_anon.method, HttpMethod::Post);
    assert_eq!(
        logout_anon.url,
        "https://pie.example.com/sub/api/auth/logout"
    );
    assert!(logout_anon.bearer_token.is_none());
    assert!(logout_anon.body.is_none());
    assert_eq!(
        logout_anon.headers,
        vec![("Accept".to_owned(), "application/json".to_owned())]
    );

    let logout_req = build_logout_request(&base, Some(&tok));
    assert_eq!(
        logout_req
            .bearer_token
            .as_ref()
            .map(AuthToken::expose_secret),
        Some("tok_123")
    );
    let logout =
        decode_logout_response(&response(200, r#"{"authenticated":false}"#)).expect("logout");
    assert_eq!(logout.authenticated, pie_protocol::BoolLiteral);
}

#[test]
fn directory_endpoint_encodes_path_queries_and_decodes() {
    let base = host("http://localhost:3000/");
    let tok = token("tok_abc");

    let dirs_default = build_list_directories_request(&base, None, None);
    assert_eq!(dirs_default.method, HttpMethod::Get);
    assert_eq!(dirs_default.url, "http://localhost:3000/api/fs/directories");
    assert!(dirs_default.bearer_token.is_none());
    assert!(dirs_default.body.is_none());
    assert_eq!(
        dirs_default.headers,
        vec![("Accept".to_owned(), "application/json".to_owned())]
    );
    let dirs_empty_path = build_list_directories_request(&base, Some(&tok), Some(""));
    assert_eq!(
        dirs_empty_path.url,
        "http://localhost:3000/api/fs/directories?path="
    );
    let dirs_path = build_list_directories_request(&base, Some(&tok), Some("/tmp/my folder?x=1"));
    assert_eq!(
        dirs_path.url,
        "http://localhost:3000/api/fs/directories?path=%2Ftmp%2Fmy+folder%3Fx%3D1"
    );
    let dirs_unicode = build_list_directories_request(&base, Some(&tok), Some("/tmp/café/日本語"));
    assert_eq!(
        dirs_unicode.url,
        "http://localhost:3000/api/fs/directories?path=%2Ftmp%2Fcaf%C3%A9%2F%E6%97%A5%E6%9C%AC%E8%AA%9E"
    );
    let dirs = decode_list_directories_response(&response(
        200,
        r#"{"directories":["a"],"parent":"/tmp","path":"/tmp/x","truncated":false}"#,
    ))
    .expect("directories");
    assert_eq!(dirs.directories, vec!["a".to_owned()]);
}

#[test]
fn transcript_endpoint_encodes_resume_queries_and_decodes() {
    let base = host("http://localhost:3000/");
    let tok = token("tok_abc");
    let sid = SessionId::parse("sess-1.a_b").expect("session id");
    let transcript_no_query = build_get_transcript_request(&base, None, &sid, None);
    assert_eq!(transcript_no_query.method, HttpMethod::Get);
    assert_eq!(
        transcript_no_query.url,
        "http://localhost:3000/api/sessions/sess-1.a_b/transcript"
    );
    assert!(transcript_no_query.bearer_token.is_none());
    assert!(transcript_no_query.body.is_none());
    assert_eq!(
        transcript_no_query.headers,
        vec![("Accept".to_owned(), "application/json".to_owned())]
    );
    let transcript_empty_query = build_get_transcript_request(
        &base,
        Some(&tok),
        &sid,
        Some(&SessionTranscriptQuery {
            entries_version: None,
            since: None,
        }),
    );
    assert_eq!(
        transcript_empty_query.url,
        "http://localhost:3000/api/sessions/sess-1.a_b/transcript"
    );
    let transcript_version_only = build_get_transcript_request(
        &base,
        Some(&tok),
        &sid,
        Some(&SessionTranscriptQuery {
            entries_version: Some(SessionEntriesVersion::parse("v1").expect("v")),
            since: None,
        }),
    );
    assert_eq!(
        transcript_version_only.url,
        "http://localhost:3000/api/sessions/sess-1.a_b/transcript?entriesVersion=v1"
    );
    let transcript_since_only = build_get_transcript_request(
        &base,
        Some(&tok),
        &sid,
        Some(&SessionTranscriptQuery {
            entries_version: None,
            since: Some(SessionEntryId::parse("e 1").expect("e")),
        }),
    );
    assert_eq!(
        transcript_since_only.url,
        "http://localhost:3000/api/sessions/sess-1.a_b/transcript?since=e+1"
    );
    let transcript_with_query = build_get_transcript_request(
        &base,
        Some(&tok),
        &sid,
        Some(&SessionTranscriptQuery {
            entries_version: Some(SessionEntriesVersion::parse("v1").expect("v")),
            since: Some(SessionEntryId::parse("e 1").expect("e")),
        }),
    );
    assert_eq!(
        transcript_with_query.url,
        "http://localhost:3000/api/sessions/sess-1.a_b/transcript?entriesVersion=v1&since=e+1"
    );
    let transcript = decode_get_transcript_response(&response(
        200,
        r#"{"entries":{"mode":"inline","data":[]},"entriesVersion":"v1","leafId":null,"mode":"full"}"#,
    ))
    .expect("transcript");
    assert_eq!(transcript.mode, SessionTranscriptMode::Full);
    let appended = decode_get_transcript_response(&response(
        200,
        r#"{"entries":{"mode":"inline","data":[]},"entriesVersion":"v2","leafId":"e2","mode":"appended"}"#,
    ))
    .expect("appended transcript");
    assert_eq!(appended.mode, SessionTranscriptMode::Appended);
    assert_eq!(
        appended.leaf_id.as_ref().map(SessionEntryId::as_str),
        Some("e2")
    );
}

#[test]
fn branch_session_endpoint_serializes_body_and_requires_201() {
    let base = host("http://localhost:3000/");
    let tok = token("tok_abc");
    let sid = SessionId::parse("sess-1.a_b").expect("session id");

    let branch_empty = build_branch_session_request(
        &base,
        None,
        &sid,
        &SessionBranchRequest {
            entry_id: None,
            position: None,
        },
    );
    assert!(branch_empty.bearer_token.is_none());
    assert_eq!(branch_empty.body.as_deref(), Some("{}"));
    assert_eq!(
        branch_empty.headers,
        vec![
            ("Accept".to_owned(), "application/json".to_owned()),
            ("Content-Type".to_owned(), "application/json".to_owned()),
        ]
    );

    let branch_req = build_branch_session_request(
        &base,
        Some(&tok),
        &sid,
        &SessionBranchRequest {
            entry_id: Some(SessionEntryId::parse("e2").expect("entry")),
            position: Some(SessionBranchPosition::At),
        },
    );
    assert_eq!(branch_req.method, HttpMethod::Post);
    assert_eq!(
        branch_req.url,
        "http://localhost:3000/api/sessions/sess-1.a_b/branch"
    );
    assert_eq!(
        branch_req.body.as_deref(),
        Some(r#"{"entryId":"e2","position":"at"}"#)
    );

    // Branch endpoint requires 201 Created, rejecting 200 OK.
    let ok_200 = response(200, r#"{"selectedText":null,"sessionId":"s2"}"#);
    assert_eq!(
        decode_branch_session_response(&ok_200)
            .expect_err("200 rejected for 201 endpoint")
            .kind(),
        &ErrorKind::Protocol
    );
    let created_null = response(201, r#"{"selectedText":null,"sessionId":"s2"}"#);
    let branched_null = decode_branch_session_response(&created_null).expect("branch 201 null");
    assert!(branched_null.selected_text.is_none());
    let created_201 = response(201, r#"{"selectedText":"hi","sessionId":"s2"}"#);
    let branched = decode_branch_session_response(&created_201).expect("branch 201");
    assert_eq!(branched.selected_text.as_deref(), Some("hi"));
    assert_eq!(branched.session_id.as_str(), "s2");
}

#[test]
fn endpoint_decoders_propagate_http_status_and_protocol_literal_errors() {
    let unauthorized = response(401, r#"{"error":"Unauthorized"}"#);
    assert_eq!(
        decode_list_directories_response(&unauthorized)
            .expect_err("401 should fail")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 401,
            retry_after_seconds: None,
        }
    );

    let rate_limited = HttpResponse {
        status: 429,
        status_text: Some("Too Many Requests".to_owned()),
        headers: vec![("Retry-After".to_owned(), "12".to_owned())],
        body: r#"{"error":"Too many login attempts"}"#.to_owned(),
    };
    assert_eq!(
        decode_login_response(&rate_limited)
            .expect_err("429 should fail")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 429,
            retry_after_seconds: NonZeroU64::new(12),
        }
    );

    let conflict = response(409, r#"{"error":"Transcript conflict"}"#);
    assert_eq!(
        decode_get_transcript_response(&conflict)
            .expect_err("409 should fail")
            .kind(),
        &ErrorKind::HttpStatus {
            status: 409,
            retry_after_seconds: None,
        }
    );

    let no_content = response(204, "");
    assert_eq!(
        decode_health_response(&no_content)
            .expect_err("204 should fail")
            .kind(),
        &ErrorKind::Protocol
    );

    let bad_login_literal = response(200, r#"{"authenticated":false,"token":"tok_1"}"#);
    assert_eq!(
        decode_login_response(&bad_login_literal)
            .expect_err("authenticated:false rejected")
            .kind(),
        &ErrorKind::Protocol
    );

    let bad_logout_literal = response(200, r#"{"authenticated":true}"#);
    assert_eq!(
        decode_logout_response(&bad_logout_literal)
            .expect_err("authenticated:true rejected")
            .kind(),
        &ErrorKind::Protocol
    );
}
