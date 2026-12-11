//! Host address and bearer token handling, transport, and session projection shared by both shells.

#[doc(inline)]
pub use auth::{AuthToken, InvalidAuthToken};
#[doc(inline)]
pub use error::{ClientError, ErrorKind};
#[doc(inline)]
pub use host::{HostAddr, HostError};
#[doc(inline)]
pub use time::{CoreClock, EpochMs, MonotonicMs};

mod auth;
pub mod cache;
pub mod core;
mod error;
mod host;
mod time;
