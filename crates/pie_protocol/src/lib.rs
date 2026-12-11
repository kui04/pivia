//! Wire types that mirror the TypeScript contract in `packages/protocol`.
//!
//! The TypeScript package is the single source of truth: every struct and enum here follows
//! the `TypeBox` schemas in `packages/protocol/src`, and the golden fixtures under
//! `packages/protocol/fixtures` drive both sides of the contract test.

pub mod auth;
pub mod fs;
pub mod health;
pub mod http;
pub mod ids;
pub mod pi_sdk;
mod serde_helpers;
pub mod session;
pub mod workspace;
pub mod ws;

pub use serde_helpers::BoolLiteral;

/// WebSocket subprotocol selected during the handshake.
pub const WS_SUBPROTOCOL: &str = "pie.v1";

/// Path of the multiplexed WebSocket endpoint under the HTTP base URL.
pub const WS_PATH: &str = "/ws";

/// Prefix under which a session token travels in `Sec-WebSocket-Protocol`.
pub const WS_AUTH_TOKEN_PROTOCOL_PREFIX: &str = "pie.token.";

/// Interval of the application-level heartbeat on every WebSocket stream.
///
/// Browsers cannot observe control frames, so both peers send this message and reset their
/// silence timer on any frame they receive.
pub const WS_HEARTBEAT_INTERVAL_MS: u64 = 15_000;

/// Silence after which a client reconnects; a re-anchor costs one snapshot slice, so this
/// side is quick.
pub const WS_HEARTBEAT_TIMEOUT_MS: u64 = 3 * WS_HEARTBEAT_INTERVAL_MS;

/// Silence after which the server drops a socket; a hidden tab batches its timers to about
/// one per minute.
pub const WS_HEARTBEAT_RELEASE_TIMEOUT_MS: u64 = 8 * WS_HEARTBEAT_INTERVAL_MS;

/// Largest UTF-8 size of an entries slice that one socket message carries inline.
///
/// A larger slice arrives as `mode: "fetch"` and the client reads it over HTTP.
pub const SESSION_TRANSCRIPT_INLINE_MAX_BYTES: usize = 64 * 1024;

/// Standard WebSocket close codes used by Pie routes.
pub mod ws_close_code {
    /// Normal closure.
    pub const NORMAL: u16 = 1000;

    /// The endpoint is going away and cannot serve the request.
    pub const GOING_AWAY: u16 = 1001;

    /// The endpoint failed on an unexpected condition.
    pub const INTERNAL_ERROR: u16 = 1011;

    /// The peer cannot keep up with the stream.
    pub const SLOW_CONSUMER: u16 = 1013;
}
