//! Golden-fixture contract tests for the HTTP payloads and the `/ws` unions.

use pie_protocol::auth::{
    AuthLoginRequest, AuthLoginResponse, AuthLogoutResponse, AuthStatusResponse,
};
use pie_protocol::fs::{DirectoryListQuery, DirectoryListResponse};
use pie_protocol::health::HealthResponse;
use pie_protocol::http::HttpErrorResponse;
use pie_protocol::ids::SessionPathParams;
use pie_protocol::session::{
    SessionBranchRequest, SessionBranchResponse, SessionCommand, SessionCommandResponse,
    SessionTranscript, SessionTranscriptQuery, SessionUiResponse,
};
use pie_protocol::workspace::CatalogStreamMessage;
use pie_protocol::ws::{WsClientMessage, WsServerMessage};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

fn load_fixtures(file: &str) -> Value {
    let text = match file {
        "http.json" => include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/protocol/fixtures/http.json"
        )),
        "ws-client.json" => include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/protocol/fixtures/ws-client.json"
        )),
        "ws-server.json" => include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/protocol/fixtures/ws-server.json"
        )),
        _ => panic!("unknown fixture file {file}"),
    };
    serde_json::from_str(text).expect("parse fixtures")
}

fn check<T>(fixtures: &Value, name: &str, checked: &mut Vec<String>)
where
    T: DeserializeOwned + Serialize,
{
    checked.push(name.to_owned());
    let samples = fixtures
        .get(name)
        .unwrap_or_else(|| panic!("missing fixtures for {name}"));
    for sample in samples["valid"].as_array().expect("valid samples") {
        let parsed: T = serde_json::from_value(sample.clone())
            .unwrap_or_else(|error| panic!("{name} rejected {sample}: {error}"));
        let round_trip = serde_json::to_value(&parsed).expect("serialize");
        assert_eq!(&round_trip, sample, "{name} did not round-trip {sample}");
    }
    for sample in samples["invalid"].as_array().expect("invalid samples") {
        // `assert!` on `is_err()` would trip `assertions_on_result_states`.
        match serde_json::from_value::<T>(sample.clone()) {
            Err(_) => {}
            Ok(_) => panic!("{name} accepted {sample}"),
        }
    }
}

fn assert_covered(fixtures: &Value, mut checked: Vec<String>) {
    checked.sort();
    let object = fixtures.as_object().expect("fixture object");
    let mut declared: Vec<String> = object.keys().cloned().collect();
    declared.sort();
    assert_eq!(checked, declared, "fixture schemas and Rust checks differ");
    for (name, samples) in object {
        let valid = samples["valid"].as_array().expect("valid samples");
        let invalid = samples["invalid"].as_array().expect("invalid samples");
        assert!(!valid.is_empty(), "{name} has no valid samples");
        assert!(!invalid.is_empty(), "{name} has no invalid samples");
    }
}

#[test]
fn http_fixtures_match_the_rust_types() {
    let fixtures = load_fixtures("http.json");
    let mut checked = Vec::new();
    check::<HttpErrorResponse>(&fixtures, "HttpErrorResponse", &mut checked);
    check::<HealthResponse>(&fixtures, "HealthResponse", &mut checked);
    check::<AuthStatusResponse>(&fixtures, "AuthStatusResponse", &mut checked);
    check::<AuthLoginRequest>(&fixtures, "AuthLoginRequest", &mut checked);
    check::<AuthLoginResponse>(&fixtures, "AuthLoginResponse", &mut checked);
    check::<AuthLogoutResponse>(&fixtures, "AuthLogoutResponse", &mut checked);
    check::<DirectoryListQuery>(&fixtures, "DirectoryListQuery", &mut checked);
    check::<DirectoryListResponse>(&fixtures, "DirectoryListResponse", &mut checked);
    check::<SessionBranchRequest>(&fixtures, "SessionBranchRequest", &mut checked);
    check::<SessionBranchResponse>(&fixtures, "SessionBranchResponse", &mut checked);
    check::<SessionPathParams>(&fixtures, "SessionPathParams", &mut checked);
    check::<SessionTranscriptQuery>(&fixtures, "SessionTranscriptQuery", &mut checked);
    check::<SessionTranscript>(&fixtures, "SessionTranscript", &mut checked);
    assert_covered(&fixtures, checked);
}

#[test]
fn ws_client_fixtures_match_the_rust_types() {
    let fixtures = load_fixtures("ws-client.json");
    let mut checked = Vec::new();
    check::<WsClientMessage>(&fixtures, "WsClientMessage", &mut checked);
    check::<SessionCommand>(&fixtures, "SessionCommand", &mut checked);
    check::<SessionUiResponse>(&fixtures, "SessionUiResponse", &mut checked);
    assert_covered(&fixtures, checked);
}

#[test]
fn ws_server_fixtures_match_the_rust_types() {
    let fixtures = load_fixtures("ws-server.json");
    let mut checked = Vec::new();
    check::<CatalogStreamMessage>(&fixtures, "CatalogStreamMessage", &mut checked);
    check::<WsServerMessage>(&fixtures, "WsServerMessage", &mut checked);
    check::<SessionCommandResponse>(&fixtures, "SessionCommandResponse", &mut checked);
    assert_covered(&fixtures, checked);
}
