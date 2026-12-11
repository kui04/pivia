//! Eviction planning that keeps the session cache within a soft budget.

use std::collections::HashSet;

use pie_protocol::ids::{HostId, SessionId};

use crate::EpochMs;

/// Default soft cache budget: 50 MiB across at most 100 sessions.
pub const DEFAULT_CACHE_BUDGET: CacheBudget = CacheBudget {
    max_sessions: 100,
    max_total_bytes: 50 * 1024 * 1024,
};

/// Soft limits that [`plan_session_eviction`] keeps the cache within.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CacheBudget {
    /// Sessions at most, counted with the pinned ones.
    pub max_sessions: usize,
    /// Approximate entry bytes at most, counted with the pinned ones.
    pub max_total_bytes: usize,
}

/// One cached session as the eviction planner sees it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EvictionCandidate {
    /// Estimated bytes of the session entries.
    pub approx_bytes: usize,
    /// Host the session belongs to.
    pub host_id: HostId,
    /// Wall-clock time of the last access.
    pub last_accessed_at_ms: EpochMs,
    /// The session.
    pub session_id: SessionId,
}

/// A session of one host: what a caller pins and what the planner evicts.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct SessionKey {
    /// Host the session belongs to.
    pub host_id: HostId,
    /// The session.
    pub session_id: SessionId,
}

/// Plans which sessions to evict so that the cache fits `budget`.
///
/// Pinned sessions stay cached even when the budget cannot be met without them. The planner
/// evicts the least recently accessed session first and breaks equal times by host and session
/// id, so the same inputs always produce the same plan.
#[must_use]
pub fn plan_session_eviction(
    candidates: &[EvictionCandidate],
    budget: CacheBudget,
    pinned: &[SessionKey],
) -> Vec<SessionKey> {
    let max_total_bytes = u128::try_from(budget.max_total_bytes).unwrap_or(u128::MAX);
    let mut total_sessions = candidates.len();
    let mut total_bytes = candidates.iter().fold(0_u128, |acc, candidate| {
        acc.saturating_add(u128::try_from(candidate.approx_bytes).unwrap_or(u128::MAX))
    });
    if total_sessions <= budget.max_sessions && total_bytes <= max_total_bytes {
        return Vec::new();
    }

    let pinned_sessions: HashSet<(&HostId, &SessionId)> =
        HashSet::from_iter(pinned.iter().map(|key| (&key.host_id, &key.session_id)));
    let mut evictable: Vec<&EvictionCandidate> = candidates
        .iter()
        .filter(|candidate| !pinned_sessions.contains(&(&candidate.host_id, &candidate.session_id)))
        .collect();
    evictable.sort_by(|a, b| {
        a.last_accessed_at_ms
            .cmp(&b.last_accessed_at_ms)
            .then_with(|| a.host_id.cmp(&b.host_id))
            .then_with(|| a.session_id.cmp(&b.session_id))
    });

    let mut evicted = Vec::with_capacity(evictable.len());
    for candidate in evictable {
        if total_sessions <= budget.max_sessions && total_bytes <= max_total_bytes {
            break;
        }
        evicted.push(SessionKey {
            host_id: candidate.host_id.clone(),
            session_id: candidate.session_id.clone(),
        });
        total_sessions = total_sessions.saturating_sub(1);
        total_bytes =
            total_bytes.saturating_sub(u128::try_from(candidate.approx_bytes).unwrap_or(u128::MAX));
    }
    evicted
}
