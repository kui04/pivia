//! Distinct monotonic and wall-clock millisecond domains shared by the client core and cache.

/// Monotonic elapsed milliseconds used for connection timers, heartbeats, and request timeouts.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct MonotonicMs(pub u64);

impl MonotonicMs {
    /// Advances this instant by `delta_ms`, saturating at [`u64::MAX`].
    #[must_use]
    pub const fn saturating_add(self, delta_ms: u64) -> Self {
        Self(self.0.saturating_add(delta_ms))
    }
}

/// Unix epoch milliseconds used for catalog timestamps, transcript updates, and cache LRU order.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct EpochMs(pub i64);

/// Both time domains supplied together when stepping [`crate::core::DriverCore`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CoreClock {
    /// Monotonic elapsed time for timers and timeouts.
    pub monotonic_ms: MonotonicMs,
    /// Wall-clock Unix epoch time for persisted metadata.
    pub epoch_ms: EpochMs,
}
