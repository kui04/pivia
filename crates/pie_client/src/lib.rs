//! Host address and bearer token handling, transport, and session projection shared by both shells.

#[doc(inline)]
pub use auth::{AuthToken, InvalidAuthToken};
#[doc(inline)]
pub use host::{HostAddr, HostError};

mod auth;
pub mod cache;
mod host;
