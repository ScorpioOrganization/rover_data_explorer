//! Per entry statistics collected while the records stream by: count, first and last receive
//! time, rate, gaps and the timing class (decision 0014).

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use rde_formats::Value;
use rde_model::TopicTiming;
use rde_schema::TimingRule;

use crate::timing::classify;

/// The three numbers of the timing decision (`timing.*` keys of the configuration).
/// Recorded in `meta.json` (`Meta::timing`): a cache made with other numbers is stale.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct TimingConfig {
    /// A periodic topic holds its value this many median intervals (`timing.periodic_hold_factor`).
    pub periodic_hold_factor: f64,
    /// Intervals with a coefficient of variation above this look irregular (`timing.on_change_cv`).
    pub on_change_cv: f64,
    /// Intervals longer than this many medians are outages and do not count in the coefficient of
    /// variation (`timing.outlier_factor`).
    pub outlier_factor: f64,
}

impl Default for TimingConfig {
    fn default() -> Self {
        Self {
            periodic_hold_factor: 2.5,
            on_change_cv: 1.0,
            outlier_factor: 10.0,
        }
    }
}

/// What `EntryStats::finish` makes of the pushed samples.
#[derive(Debug, Clone, PartialEq)]
pub struct StatsResult {
    pub count: u64,
    /// Receive time of the first sample in file order.
    pub first_ns: Option<i64>,
    /// Receive time of the last sample in file order.
    pub last_ns: Option<i64>,
    /// `(count - 1) / ((last - first) / 1e9)`; `None` with fewer than 2 samples or no time span.
    pub rate_hz: Option<f64>,
    pub timing: TopicTiming,
    /// Silences of a periodic topic, half open `[a + hold, b)`.
    pub gaps: Vec<(i64, i64)>,
    /// Consecutive pairs whose receive time goes back.
    pub backwards_steps: u64,
}

/// Collects the receive time of every sample and whether its value differs from the previous one.
#[derive(Debug, Clone, Default)]
pub struct EntryStats {
    times: Vec<i64>,
    last_hash: Option<u64>,
    changed_pairs: u64,
}

impl EntryStats {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds one sample in file order. The value is hashed without its top level `header`, whose
    /// stamp changes at every sample.
    pub fn push(&mut self, t_ns: i64, value: &Value) {
        let hash = hash_sample(value);
        if self.last_hash.is_some_and(|previous| previous != hash) {
            self.changed_pairs += 1;
        }
        self.last_hash = Some(hash);
        self.times.push(t_ns);
    }

    /// The statistics of the samples pushed so far. `rule` is the semantics timing rule of the
    /// entry; `session_end_ns` bounds the hold of an on change topic.
    pub fn finish(
        &self,
        rule: Option<TimingRule>,
        cfg: &TimingConfig,
        session_end_ns: i64,
    ) -> StatsResult {
        self.finish_with_hints(rule, false, cfg, session_end_ns)
    }

    /// `finish` with what the session manifest says. `latched`: the entry was recorded with
    /// `transient_local` or `last_message_only`, so a sample holds until the next one, unless
    /// `rule` decides.
    pub fn finish_with_hints(
        &self,
        rule: Option<TimingRule>,
        latched: bool,
        cfg: &TimingConfig,
        session_end_ns: i64,
    ) -> StatsResult {
        let count = self.times.len() as u64;
        let first_ns = self.times.first().copied();
        let last_ns = self.times.last().copied();

        let mut intervals = Vec::new();
        let mut backwards_steps = 0;
        for pair in self.times.windows(2) {
            let dt = pair[1].saturating_sub(pair[0]);
            if dt > 0 {
                intervals.push(dt);
            } else if dt < 0 {
                backwards_steps += 1;
            }
        }

        let rate_hz = match (first_ns, last_ns) {
            (Some(first), Some(last)) if count >= 2 && last > first => {
                Some((count - 1) as f64 / ((last - first) as f64 / 1e9))
            }
            _ => None,
        };

        let pairs = count.saturating_sub(1);
        let changed_share = if pairs == 0 {
            0.0
        } else {
            self.changed_pairs as f64 / pairs as f64
        };
        let timing = classify(
            rule,
            latched,
            cfg,
            count,
            &intervals,
            changed_share,
            first_ns,
            session_end_ns,
        );

        let mut gaps = Vec::new();
        if timing.class != rde_model::TimingClass::OnChange {
            let hold_ns = timing.hold_s * 1e9;
            let hold_i = hold_ns.round() as i64;
            for pair in self.times.windows(2) {
                let (a, b) = (pair[0], pair[1]);
                if a < b && ((b - a) as f64) > hold_ns {
                    gaps.push((a + hold_i, b));
                }
            }
        }

        StatsResult {
            count,
            first_ns,
            last_ns,
            rate_hz,
            timing,
            gaps,
            backwards_steps,
        }
    }
}

fn hash_sample(value: &Value) -> u64 {
    let mut hasher = DefaultHasher::new();
    match value {
        Value::Map(fields) => {
            0u8.hash(&mut hasher);
            hash_fields(
                fields.iter().filter(|(name, _)| name != "header"),
                &mut hasher,
            );
        }
        other => hash_value(other, &mut hasher),
    }
    hasher.finish()
}

/// Map fields in any order give the same hash: each field is hashed alone and the results add up.
fn hash_fields<'a>(fields: impl Iterator<Item = &'a (String, Value)>, hasher: &mut DefaultHasher) {
    let mut sum = 0u64;
    let mut n = 0u64;
    for (name, value) in fields {
        let mut one = DefaultHasher::new();
        name.hash(&mut one);
        hash_value(value, &mut one);
        sum = sum.wrapping_add(one.finish());
        n += 1;
    }
    n.hash(hasher);
    sum.hash(hasher);
}

fn hash_value(value: &Value, h: &mut DefaultHasher) {
    match value {
        Value::Null => 1u8.hash(h),
        Value::Bool(v) => (2u8, *v).hash(h),
        Value::Int(v) => (3u8, *v).hash(h),
        Value::UInt(v) => (4u8, *v).hash(h),
        Value::Float(v) => (5u8, v.to_bits()).hash(h),
        Value::Text(v) => (6u8, v).hash(h),
        Value::Char(v) => (7u8, *v).hash(h),
        Value::NumList(v) => {
            8u8.hash(h);
            v.len().hash(h);
            for x in v {
                x.to_bits().hash(h);
            }
        }
        Value::BoolList(v) => (9u8, v).hash(h),
        Value::Bytes(v) => (10u8, v).hash(h),
        Value::List(v) => {
            11u8.hash(h);
            v.len().hash(h);
            for x in v {
                hash_value(x, h);
            }
        }
        Value::Map(fields) => {
            12u8.hash(h);
            hash_fields(fields.iter(), h);
        }
    }
}
