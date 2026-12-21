//! The timing class of a topic (decision 0014) and the topic note that explains it.

use rde_model::{TimingClass, TopicNote, TopicTiming};
use rde_schema::TimingRule;

use crate::stats::TimingConfig;

/// Median of positive intervals in nanoseconds; the mean of the two middle ones for an even
/// count. `NaN` for an empty slice, which callers never pass.
pub(crate) fn median_ns(intervals: &[i64]) -> f64 {
    if intervals.is_empty() {
        return f64::NAN;
    }
    let mut sorted = intervals.to_vec();
    sorted.sort_unstable();
    let n = sorted.len();
    if n % 2 == 1 {
        sorted[n / 2] as f64
    } else {
        (sorted[n / 2 - 1] as f64 + sorted[n / 2] as f64) / 2.0
    }
}

/// Decides the class of a topic from the semantics rule, the manifest and the data.
///
/// `intervals` are the positive receive time differences of consecutive samples in file order,
/// `changed_share` the share of consecutive pairs whose value differs. A `Periodic` rule applies
/// only with at least one interval. Then a topic the manifest marks `latched` is on
/// change; the manifest never makes one periodic. Otherwise the data rules decide, and fewer than
/// 3 samples or no interval at all mean on change, so no median or deviation is ever taken over
/// an empty set.
#[allow(clippy::too_many_arguments)]
pub(crate) fn classify(
    rule: Option<TimingRule>,
    latched: bool,
    cfg: &TimingConfig,
    count: u64,
    intervals: &[i64],
    changed_share: f64,
    first_ns: Option<i64>,
    session_end_ns: i64,
) -> TopicTiming {
    let on_change = |decided_by: &str| TopicTiming {
        class: TimingClass::OnChange,
        hold_s: match first_ns {
            Some(first) => (session_end_ns.saturating_sub(first) as f64 / 1e9).max(0.0),
            None => 0.0,
        },
        decided_by: decided_by.to_string(),
    };
    let periodic = |median_ns: f64, decided_by: &str| {
        let median_interval_s = median_ns / 1e9;
        TopicTiming {
            class: TimingClass::Periodic { median_interval_s },
            hold_s: cfg.periodic_hold_factor * median_interval_s,
            decided_by: decided_by.to_string(),
        }
    };

    if rule == Some(TimingRule::OnChange) {
        return on_change("semantics");
    }
    if rule == Some(TimingRule::Periodic) && !intervals.is_empty() {
        return periodic(median_ns(intervals), "semantics");
    }
    if latched {
        return on_change("manifest");
    }
    if count < 3 || intervals.is_empty() {
        return on_change("data");
    }

    let median = median_ns(intervals);
    // Outages (intervals far above the median) are dropped before the spread is measured.
    let kept: Vec<f64> = intervals
        .iter()
        .map(|i| *i as f64)
        .filter(|i| *i <= cfg.outlier_factor * median)
        .collect();
    let cv = if kept.is_empty() {
        // Only with an outlier factor below 1; no spread can be measured.
        0.0
    } else {
        let n = kept.len() as f64;
        let mean = kept.iter().sum::<f64>() / n;
        let variance = kept.iter().map(|i| (i - mean) * (i - mean)).sum::<f64>() / n;
        variance.sqrt() / mean
    };

    if cv > cfg.on_change_cv && changed_share > 0.5 {
        on_change("data")
    } else {
        periodic(median, "data")
    }
}

/// The note that tells the UI how the timing of a topic was decided.
pub fn timing_note(timing: &TopicTiming) -> TopicNote {
    match &timing.class {
        TimingClass::Periodic { median_interval_s } => TopicNote {
            code: "timing_periodic".to_string(),
            params: serde_json::json!({
                "median_interval_s": median_interval_s,
                "hold_s": timing.hold_s,
                "decided_by": timing.decided_by,
            }),
        },
        TimingClass::OnChange => TopicNote {
            code: "timing_on_change".to_string(),
            params: serde_json::json!({ "decided_by": timing.decided_by }),
        },
    }
}
