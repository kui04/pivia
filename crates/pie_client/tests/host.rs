//! The web client's host cases, with an explicit scheme in every accepted address.

use std::collections::HashSet;

use pie_client::{HostAddr, HostError};

/// Asserts that `raw` parses into the two endpoint URLs.
fn assert_endpoints(raw: &str, http_base_url: &str, ws_url: &str) {
    let Ok(host) = HostAddr::parse(raw) else {
        panic!("{raw:?} was rejected");
    };
    assert_eq!(host.http_base_url(), http_base_url);
    assert_eq!(host.ws_url(), ws_url);
    assert_eq!(host.to_string(), http_base_url);
    assert_eq!(raw.parse::<HostAddr>(), Ok(host));
}

/// The reason `raw` was rejected, or `Ok` when the address was accepted.
fn rejection(raw: &str) -> Result<(), HostError> {
    HostAddr::parse(raw).map(|_| ())
}

#[test]
fn loopback_hosts_keep_http() {
    assert_endpoints(
        "http://localhost:3000",
        "http://localhost:3000",
        "ws://localhost:3000/ws",
    );
    assert_endpoints(
        "HTTP://LOCALHOST:3000",
        "http://localhost:3000",
        "ws://localhost:3000/ws",
    );
    assert_endpoints(
        "http://127.0.0.1:4123/",
        "http://127.0.0.1:4123",
        "ws://127.0.0.1:4123/ws",
    );
    assert_endpoints(
        "http://[::1]:8080",
        "http://[::1]:8080",
        "ws://[::1]:8080/ws",
    );
    assert_endpoints("http://[::1]", "http://[::1]", "ws://[::1]/ws");
}

#[test]
fn remote_hosts_use_https() {
    assert_endpoints(
        "  https://my-mac.tail123.ts.net  ",
        "https://my-mac.tail123.ts.net",
        "wss://my-mac.tail123.ts.net/ws",
    );
}

#[test]
fn explicit_schemes_and_base_paths_are_preserved() {
    assert_endpoints(
        "http://192.168.1.10:3000/pie///",
        "http://192.168.1.10:3000/pie",
        "ws://192.168.1.10:3000/pie/ws",
    );
    assert_endpoints(
        "https://pie.example.com/sub",
        "https://pie.example.com/sub",
        "wss://pie.example.com/sub/ws",
    );
    assert_endpoints(
        "http://pie.example.com:80",
        "http://pie.example.com",
        "ws://pie.example.com/ws",
    );
}

#[test]
fn requires_an_explicit_scheme() {
    assert_eq!(rejection("localhost:3000"), Err(HostError::InvalidScheme));
    assert_eq!(rejection("127.0.0.1:4123"), Err(HostError::InvalidScheme));
    assert_eq!(rejection("[::1]:8080"), Err(HostError::InvalidScheme));
    assert_eq!(
        rejection("my-mac.tail123.ts.net"),
        Err(HostError::InvalidScheme)
    );
    assert_eq!(
        rejection("example.com/a://b"),
        Err(HostError::InvalidScheme)
    );
    assert_eq!(
        rejection("ws://localhost:3000"),
        Err(HostError::InvalidScheme)
    );
    assert_eq!(
        rejection("ftp://example.com"),
        Err(HostError::InvalidScheme)
    );
}

#[test]
fn rejects_invalid_addresses() {
    assert_eq!(rejection("   "), Err(HostError::Empty));
    assert_eq!(rejection("https://"), Err(HostError::MissingHostname));
    assert_eq!(rejection("https:///path"), Err(HostError::MissingHostname));
    assert_eq!(rejection("http://127.0.0.1:abc"), Err(HostError::Malformed));
    assert_eq!(
        rejection("https://user:pass@example.com"),
        Err(HostError::Credentials)
    );
    assert_eq!(
        rejection("https://example.com?foo=bar"),
        Err(HostError::QueryOrFragment)
    );
    assert_eq!(
        rejection("https://example.com#hash"),
        Err(HostError::QueryOrFragment)
    );
}

#[test]
fn reasons_are_user_facing_and_addrs_hash_by_normalized_value() {
    assert_eq!(HostError::Empty.to_string(), "Host address is required.");
    assert_eq!(HostError::Malformed.to_string(), "Invalid host address.");
    assert_eq!(
        HostError::MissingHostname.to_string(),
        "Host address must include a hostname."
    );

    let mut set = HashSet::new();
    set.insert(HostAddr::parse("http://LOCALHOST:80/").expect("host"));
    assert!(set.contains(&HostAddr::parse("http://localhost").expect("host")));
}
