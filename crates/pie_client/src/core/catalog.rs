//! Live catalog of the sessions on the host the client is connected to.

use pie_protocol::ids::SessionId;
use pie_protocol::workspace::{CatalogSnapshot, SessionSummary};

use crate::EpochMs;

/// Sessions as the server last described them.
///
/// Rows keep the order they arrived in; the sidebar projection sorts them, so a row that
/// changes keeps its place here and does not jump around on stream updates.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CatalogState {
    sessions: Vec<SessionSummary>,
    updated_at_ms: Option<EpochMs>,
}

impl CatalogState {
    /// The rows in arrival order.
    #[must_use]
    pub fn sessions(&self) -> &[SessionSummary] {
        &self.sessions
    }

    /// Server time of the last snapshot, in Unix epoch milliseconds.
    #[must_use]
    pub fn updated_at_ms(&self) -> Option<EpochMs> {
        self.updated_at_ms
    }

    /// Replaces every row with the catalog of `snapshot`.
    pub fn replace(&mut self, snapshot: CatalogSnapshot) {
        self.sessions = snapshot.sessions;
        self.updated_at_ms = Some(EpochMs(snapshot.updated_at_ms));
    }

    /// Replaces the row of `session`, or adds it in front when the catalog has none.
    pub fn upsert(&mut self, session: SessionSummary) {
        match self
            .sessions
            .iter()
            .position(|known| known.id == session.id)
        {
            Some(index) => self.sessions[index] = session,
            None => self.sessions.insert(0, session),
        }
    }

    /// Drops the row of `id`, if the catalog has one.
    pub fn remove(&mut self, id: &SessionId) {
        self.sessions.retain(|known| known.id != *id);
    }
}
