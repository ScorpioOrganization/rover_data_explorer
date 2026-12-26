//! Replaying a voxel history and telling which stretches of time it can be trusted for.
//!
//! A history is valid from a FULL on. A DELTA is never applied to a map that is not valid.

use serde::{Deserialize, Serialize};

use crate::store::BlockStore;
use crate::wire::{BlockKey, UpdateKind, VoxelError, VoxelUpdate, decode_payload};

/// Why a stretch of time has no map.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InvalidReason {
    /// Nothing but DELTAs so far.
    NoInitialFull,
    /// A `sequence` that is not the previous one plus 1.
    SequenceGap,
    /// Another voxelizer session.
    NewSession,
    /// A DELTA with another resolution than the map.
    ResolutionMismatch,
    /// A payload that cannot be decoded.
    DecodeError,
    /// The map does not fit a keyframe.
    MapTooLarge,
}

impl InvalidReason {
    /// The name in `validity.json` and in the `voxel_validity` events.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoInitialFull => "no_initial_full",
            Self::SequenceGap => "sequence_gap",
            Self::NewSession => "new_session",
            Self::ResolutionMismatch => "resolution_mismatch",
            Self::DecodeError => "decode_error",
            Self::MapTooLarge => "map_too_large",
        }
    }
}

/// A half open stretch `[t0_ns, t1_ns)`; `reason` is `None` exactly when it is valid. An invalid
/// stretch carries the session and resolution of the message that started it.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct ValidityInterval {
    pub t0_ns: i64,
    pub t1_ns: i64,
    pub valid: bool,
    pub reason: Option<InvalidReason>,
    pub session: u64,
    pub resolution: f64,
}

/// A valid stretch with one session and resolution.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Segment {
    pub t0_ns: i64,
    pub t1_ns: i64,
    pub session: u64,
    pub resolution: f64,
}

/// Follows a replay. Every method does nothing by default.
pub trait ReplayObserver {
    /// `update` changed the map to `store`; `payload` is decompressed. `changed` lists the blocks
    /// a DELTA changed and is empty for a FULL, which replaces the whole map.
    fn applied(
        &mut self,
        update: &VoxelUpdate,
        payload: &[u8],
        store: &BlockStore,
        changed: &[BlockKey],
    ) {
        let _ = (update, payload, store, changed);
    }
    /// Comes before [`ReplayObserver::applied`] of a DELTA: the blocks it changed, with the masks
    /// they had before.
    fn delta_replaced(
        &mut self,
        update: &VoxelUpdate,
        store: &BlockStore,
        old: &[(BlockKey, u32)],
    ) {
        let _ = (update, store, old);
    }
    /// Comes before [`ReplayObserver::applied`] of a FULL inside a segment: the map it replaced.
    fn map_replaced(&mut self, update: &VoxelUpdate, store: &BlockStore, old: &BlockStore) {
        let _ = (update, store, old);
    }
    /// The map is valid and about to stop being so; `store` is still the last valid map. Comes
    /// right before [`ReplayObserver::invalidated`].
    fn breaking(&mut self, store: &BlockStore) {
        let _ = store;
    }
    /// The map was valid and is not after `t_ns`, the time of the last applied message.
    fn invalidated(&mut self, t_ns: i64, reason: InvalidReason) {
        let _ = (t_ns, reason);
    }
    /// A segment begins; its end is not known yet, so `t1_ns` equals `t0_ns`.
    fn segment_started(&mut self, segment: &Segment) {
        let _ = segment;
    }
}

/// What a whole history came to.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct ReplaySummary {
    /// Contiguous, from the first message to the end; empty stretches are left out.
    pub validity: Vec<ValidityInterval>,
    /// Every segment that was started, also one of zero length.
    pub segments: Vec<Segment>,
    pub updates: u64,
    pub fulls: u64,
    pub deltas: u64,
    /// Payloads that could not be decoded.
    pub bad_updates: u64,
}

/// The stretch that is still open.
struct Open {
    t0_ns: i64,
    reason: Option<InvalidReason>,
    session: u64,
    resolution: f64,
}

/// Replays updates in record order.
#[derive(Default)]
pub struct Replay {
    store: BlockStore,
    /// Session and sequence of the latest message.
    last: Option<(u64, u64)>,
    /// Receive time of the latest applied message.
    applied_ns: i64,
    open: Option<Open>,
    summary: ReplaySummary,
}

impl Replay {
    pub fn new() -> Self {
        Self::default()
    }

    /// The map after the latest applied message. It is stale while [`Replay::is_valid`] is false.
    pub fn store(&self) -> &BlockStore {
        &self.store
    }

    pub fn is_valid(&self) -> bool {
        self.open.as_ref().is_some_and(|o| o.reason.is_none())
    }

    /// Takes the next message. Never fails: bad data makes the history invalid.
    pub fn push(&mut self, update: &VoxelUpdate, observer: &mut dyn ReplayObserver) {
        self.summary.updates += 1;
        match update.kind {
            UpdateKind::Full => self.summary.fulls += 1,
            UpdateKind::Delta => self.summary.deltas += 1,
        }
        let last = self.last.replace((update.session, update.sequence));
        if self.open.is_none() {
            self.open = Some(Open {
                t0_ns: update.t_ns,
                reason: Some(InvalidReason::NoInitialFull),
                session: update.session,
                resolution: update.resolution,
            });
        }
        let broken = last.and_then(|(session, sequence)| {
            if session != update.session {
                Some(InvalidReason::NewSession)
            } else if sequence.checked_add(1) != Some(update.sequence) {
                Some(InvalidReason::SequenceGap)
            } else {
                None
            }
        });
        if let Some(reason) = broken {
            self.invalidate(update.session, update.resolution, reason, observer);
        }
        match update.kind {
            UpdateKind::Full => self.full(update, observer),
            UpdateKind::Delta => self.delta(update, observer),
        }
    }

    /// Tells the replay that a message could not be read at all (an `Err` row of
    /// `read_updates`): the history is broken from the last applied message on, as for an
    /// undecodable payload, and it is counted in `bad_updates`.
    pub fn skip_bad_update(&mut self, observer: &mut dyn ReplayObserver) {
        self.summary.bad_updates += 1;
        if let Some(open) = &self.open {
            let (session, resolution) = (open.session, open.resolution);
            self.invalidate(session, resolution, InvalidReason::DecodeError, observer);
        }
    }

    /// Tells the replay that the map after the last applied message is too large to be kept: the
    /// history is broken from that message on.
    pub(crate) fn map_too_large(&mut self, observer: &mut dyn ReplayObserver) {
        if let Some(open) = &self.open {
            let (session, resolution) = (open.session, open.resolution);
            self.invalidate(session, resolution, InvalidReason::MapTooLarge, observer);
        }
    }

    /// Ends the history at `end_ns`. Intervals are half open, so a FULL exactly at `end_ns` gets
    /// no valid interval: `end_ns` must be after the last message.
    pub fn finish(mut self, end_ns: i64) -> ReplaySummary {
        self.close(end_ns);
        self.summary
    }

    fn full(&mut self, update: &VoxelUpdate, observer: &mut dyn ReplayObserver) {
        let payload = decode_payload(update).and_then(|payload| {
            if !(update.resolution.is_finite() && update.resolution > 0.0) {
                return Err(VoxelError::Decompress("bad resolution".to_owned()));
            }
            let old = self.store.replace_full_returning(&payload)?;
            Ok((payload, old))
        });
        let Ok((payload, old)) = payload else {
            self.summary.bad_updates += 1;
            self.invalidate(
                update.session,
                update.resolution,
                InvalidReason::DecodeError,
                observer,
            );
            return;
        };
        let same_segment = self.open.as_ref().is_some_and(|o| {
            o.reason.is_none() && o.session == update.session && o.resolution == update.resolution
        });
        if same_segment {
            observer.map_replaced(update, &self.store, &old);
        }
        drop(old);
        if !same_segment {
            let t_ns = self.close(update.t_ns);
            let segment = Segment {
                t0_ns: t_ns,
                t1_ns: t_ns,
                session: update.session,
                resolution: update.resolution,
            };
            self.open = Some(Open {
                t0_ns: t_ns,
                reason: None,
                session: update.session,
                resolution: update.resolution,
            });
            observer.segment_started(&segment);
            self.summary.segments.push(segment);
        }
        self.applied_ns = update.t_ns;
        observer.applied(update, &payload, &self.store, &[]);
    }

    fn delta(&mut self, update: &VoxelUpdate, observer: &mut dyn ReplayObserver) {
        let Some(open) = self.open.as_ref().filter(|o| o.reason.is_none()) else {
            return;
        };
        if open.resolution != update.resolution {
            self.invalidate(
                update.session,
                update.resolution,
                InvalidReason::ResolutionMismatch,
                observer,
            );
            return;
        }
        let applied = decode_payload(update).and_then(|payload| {
            let changed = self.store.apply_delta_replacing(&payload)?;
            Ok((payload, changed))
        });
        match applied {
            Ok((payload, changed)) => {
                self.applied_ns = update.t_ns;
                observer.delta_replaced(update, &self.store, &changed);
                let keys: Vec<BlockKey> = changed.into_iter().map(|(key, _)| key).collect();
                observer.applied(update, &payload, &self.store, &keys);
            }
            Err(_) => {
                self.summary.bad_updates += 1;
                self.invalidate(
                    update.session,
                    update.resolution,
                    InvalidReason::DecodeError,
                    observer,
                );
            }
        }
    }

    /// Ends a valid stretch at the last applied message and opens an invalid one. A history that
    /// is invalid already keeps its first reason.
    fn invalidate(
        &mut self,
        session: u64,
        resolution: f64,
        reason: InvalidReason,
        observer: &mut dyn ReplayObserver,
    ) {
        if !self.is_valid() {
            return;
        }
        observer.breaking(&self.store);
        let t_ns = self.close(self.applied_ns);
        self.open = Some(Open {
            t0_ns: t_ns,
            reason: Some(reason),
            session,
            resolution,
        });
        observer.invalidated(t_ns, reason);
    }

    /// Closes the open stretch at `t_ns` (not before its start) and returns that time.
    fn close(&mut self, t_ns: i64) -> i64 {
        let Some(open) = self.open.take() else {
            return t_ns;
        };
        let t1_ns = t_ns.max(open.t0_ns);
        if open.reason.is_none()
            && let Some(segment) = self.summary.segments.last_mut()
        {
            segment.t1_ns = t1_ns;
        }
        if t1_ns > open.t0_ns {
            self.summary.validity.push(ValidityInterval {
                t0_ns: open.t0_ns,
                t1_ns,
                valid: open.reason.is_none(),
                reason: open.reason,
                session: open.session,
                resolution: open.resolution,
            });
        }
        t1_ns
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::HistoryBuilder;

    #[test]
    fn a_full_after_a_gap_leaves_the_lost_stretch_invalid() {
        let mut h = HistoryBuilder::new();
        h.full(0, 0, &[]).heartbeat(10, 1).full(30, 5, &[]);
        let mut replay = Replay::new();
        for update in h.build() {
            replay.push(&update, &mut Nothing);
        }
        assert!(replay.is_valid());
        let summary = replay.finish(40);
        let got: Vec<(i64, i64, Option<InvalidReason>)> = summary
            .validity
            .iter()
            .map(|v| (v.t0_ns, v.t1_ns, v.reason))
            .collect();
        assert_eq!(
            got,
            [
                (0, 10, None),
                (10, 30, Some(InvalidReason::SequenceGap)),
                (30, 40, None)
            ]
        );
    }

    #[test]
    fn a_skipped_bad_update_breaks_from_the_last_applied_message() {
        let mut h = HistoryBuilder::new();
        h.full(0, 0, &[]).heartbeat(10, 1);
        let mut replay = Replay::new();
        for update in h.build() {
            replay.push(&update, &mut Nothing);
        }
        replay.skip_bad_update(&mut Nothing);
        assert!(!replay.is_valid());
        let summary = replay.finish(40);
        assert_eq!(summary.bad_updates, 1);
        let got: Vec<(i64, i64, Option<InvalidReason>)> = summary
            .validity
            .iter()
            .map(|v| (v.t0_ns, v.t1_ns, v.reason))
            .collect();
        assert_eq!(
            got,
            [(0, 10, None), (10, 40, Some(InvalidReason::DecodeError))]
        );
        assert_eq!(summary.segments[0].t1_ns, 10);
    }

    struct Nothing;
    impl ReplayObserver for Nothing {}
}
