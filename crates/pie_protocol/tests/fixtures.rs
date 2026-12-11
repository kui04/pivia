//! Golden-fixture contract test for the Phase 1a HTTP payloads.

use std::fs;

use pie_protocol::auth::{
    AuthLoginRequest, AuthLoginResponse, AuthLogoutResponse, AuthStatusResponse,
};
use pie_protocol::fs::{DirectoryListQuery, DirectoryListResponse};
use pie_protocol::health::HealthResponse;
use pie_protocol::http::HttpErrorResponse;
use pie_protocol::session::{SessionBranchRequest, SessionBranchResponse};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

const FIXTURES_PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/protocol/fixtures/http.json"
);

fn load_fixtures() -> Value {
    let text = fs::read_to_string(FIXTURES_PATH).expect("read http fixtures");
    serde_json::from_str(&text).expect("parse http fixtures")
}

fn check<T>(fixtures: &Value, name: &str)
where
    T: DeserializeOwned + Serialize,
{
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

#[test]
fn http_fixtures_match_the_rust_types() {
    let fixtures = load_fixtures();
    check::<HttpErrorResponse>(&fixtures, "HttpErrorResponse");
    check::<HealthResponse>(&fixtures, "HealthResponse");
    check::<AuthStatusResponse>(&fixtures, "AuthStatusResponse");
    check::<AuthLoginRequest>(&fixtures, "AuthLoginRequest");
    check::<AuthLoginResponse>(&fixtures, "AuthLoginResponse");
    check::<AuthLogoutResponse>(&fixtures, "AuthLogoutResponse");
    check::<DirectoryListQuery>(&fixtures, "DirectoryListQuery");
    check::<DirectoryListResponse>(&fixtures, "DirectoryListResponse");
    check::<SessionBranchRequest>(&fixtures, "SessionBranchRequest");
    check::<SessionBranchResponse>(&fixtures, "SessionBranchResponse");
}
