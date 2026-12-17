//! The schema of an ingested session: topics, fields and their statistics.

use rde_schema::{ResolvedBy, Role};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Type of a column of a session table.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ColumnType {
    Bool,
    Int,
    #[serde(rename = "uint")]
    UInt,
    Float,
    Text,
    Enum,
    FloatList,
    IntList,
    TextList,
}

/// One column of a topic table, as the UI sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FieldInfo {
    /// The `FieldRef` as a string.
    pub field: String,
    /// Parquet column name, the dotted path.
    pub column: String,
    pub ty: ColumnType,
    pub unit: Option<String>,
    /// `FieldSemantics.label`, filled by the Flattener.
    pub label: Option<String>,
    #[ts(type = "Array<[number, string]> | null")]
    pub enum_labels: Option<Vec<(i64, String)>>,
    pub role: Option<Role>,
    pub derived: bool,
    pub min: Option<f64>,
    pub max: Option<f64>,
    #[ts(type = "number")]
    pub null_count: u64,
}

/// A child table: the elements of a message array.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ChildTableInfo {
    /// `<entry>__<field>`.
    pub table: String,
    pub field: String,
    pub fields: Vec<FieldInfo>,
    /// Index of the list among the fields of its object, in the order of the message definition
    /// (inferred types: in the sorted order of the fields).
    #[serde(default)]
    #[ts(optional, as = "Option<u32>")]
    pub position: u32,
    /// Column that tells the elements apart (`element_key` of the semantics); `None`: the list
    /// index does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub element_key: Option<String>,
}

/// A fact about a topic the UI explains. The UI translates `topics.note.<code>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TopicNote {
    pub code: String,
    pub params: serde_json::Value,
}

/// How the values of a topic hold between samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum TimingClass {
    Periodic { median_interval_s: f64 },
    OnChange,
}

/// Timing of a topic.
///
/// `hold_s`: periodic = periodic_hold_factor * median; on change = (session_end_ns - first_ns) / 1e9
/// (treat as unbounded), 0.0 with no sample.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TopicTiming {
    pub class: TimingClass,
    pub hold_s: f64,
    /// `data`, `semantics` or `manifest`.
    pub decided_by: String,
}

/// One topic (entry) of a session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TopicInfo {
    pub entry: String,
    pub full_type: Option<String>,
    pub short_type: Option<String>,
    pub resolved_by: ResolvedBy,
    pub format: String,
    #[ts(type = "number")]
    pub count: u64,
    pub rate_hz: Option<f64>,
    #[ts(type = "number | null")]
    pub first_ns: Option<i64>,
    #[ts(type = "number | null")]
    pub last_ns: Option<i64>,
    pub has_stamp: bool,
    pub timing: TopicTiming,
    pub fields: Vec<FieldInfo>,
    pub children: Vec<ChildTableInfo>,
    pub notes: Vec<TopicNote>,
}

/// The schema of an ingested session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionSchema {
    pub session_key: String,
    #[ts(type = "number")]
    pub start_ns: i64,
    #[ts(type = "number")]
    pub end_ns: i64,
    pub topics: Vec<TopicInfo>,
}
