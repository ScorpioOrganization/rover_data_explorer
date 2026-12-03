//! Time intervals and the conditions that mark, keep or drop time ranges.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::ModelError;

/// A half open time range `[t0_ns, t1_ns)` in ns since the Unix epoch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Interval {
    #[ts(type = "number")]
    pub t0_ns: i64,
    #[ts(type = "number")]
    pub t1_ns: i64,
}

impl Interval {
    /// An interval with `t1_ns > t0_ns`; an empty or reversed one is an `InvalidRequest`.
    pub fn new(t0_ns: i64, t1_ns: i64) -> Result<Self, ModelError> {
        let interval = Interval { t0_ns, t1_ns };
        interval.check()?;
        Ok(interval)
    }

    /// `InvalidRequest` unless `t1_ns > t0_ns`. Deserialization does not check it, so readers of
    /// requests call this (through `QueryRequest::validate`).
    pub fn check(&self) -> Result<(), ModelError> {
        if self.t1_ns > self.t0_ns {
            Ok(())
        } else {
            Err(ModelError::InvalidRequest(format!(
                "empty interval [{}, {})",
                self.t0_ns, self.t1_ns
            )))
        }
    }

    /// Length in ns.
    pub fn len_ns(&self) -> i64 {
        self.t1_ns - self.t0_ns
    }

    /// True when `t0_ns <= t_ns < t1_ns`.
    pub fn contains(&self, t_ns: i64) -> bool {
        self.t0_ns <= t_ns && t_ns < self.t1_ns
    }
}

/// Comparison of a condition. `Changed` marks `[t, t + value s)` after each change of the field,
/// 1 s when `value` is null.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum CondOp {
    #[serde(rename = "==")]
    Eq,
    #[serde(rename = "!=")]
    Ne,
    #[serde(rename = "<")]
    Lt,
    #[serde(rename = "<=")]
    Le,
    #[serde(rename = ">")]
    Gt,
    #[serde(rename = ">=")]
    Ge,
    #[serde(rename = "in")]
    In,
    #[serde(rename = "changed")]
    Changed,
}

/// What a condition does to the time it matches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CondMode {
    /// Marks the matched time; the data stays.
    Highlight,
    /// Keeps only the matched time.
    Only,
    /// Drops the matched time.
    Exclude,
}

/// The test of a condition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum CondExpr {
    /// `field op value`; `value` is a number, a string (an enum label), a bool, a list of them
    /// for `in`, or null for `changed` (1 s).
    Compare {
        field: String,
        op: CondOp,
        #[ts(type = "number | string | boolean | Array<number | string | boolean> | null")]
        value: serde_json::Value,
    },
    /// The point (`x`, `y`) lies in the rectangle `[x0, x1] x [y0, y1]`; evaluated from M3.6.
    InArea {
        x: String,
        y: String,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
    },
}

/// A condition of a workspace or a view.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Condition {
    pub id: String,
    pub expr: CondExpr,
    /// Matches shorter than this many seconds are dropped; None keeps every match.
    #[serde(default)]
    pub min_duration_s: Option<f64>,
    pub mode: CondMode,
    pub enabled: bool,
}
