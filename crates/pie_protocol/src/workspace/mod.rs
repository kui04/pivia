//! Workspace catalog wire types.

mod stream;
mod summary;

pub use stream::{CatalogSnapshot, CatalogStreamMessage};
pub use summary::{SessionRuntimeState, SessionSummary};
