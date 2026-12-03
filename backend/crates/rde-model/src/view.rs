//! The ViewSpec: what a view shows, how it maps fields to shelves and which time it covers.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::condition::{CondExpr, Condition, Interval};
use crate::field_ref::FieldRef;
use crate::schema::SessionSchema;

/// The kind of a view; each kind has its own folder in the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ViewKind {
    TimeSeries,
    Table,
    Events,
    Summary,
    Map2d,
    Scatter,
    Bar,
    Histogram,
    Scene3d,
}

/// Aggregation of the values of a bin or a group.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Aggregate {
    Mean,
    Min,
    Max,
    Count,
    Median,
    Sum,
    First,
    Last,
}

/// How a time axis shows its values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TimeFormat {
    /// Clock time in the browser's time zone (or UTC).
    Clock,
    /// Elapsed time since the session start, `h:mm:ss`.
    SinceStart,
    /// Elapsed seconds since the session start.
    SecondsSinceStart,
}

/// Binning of an encoding: a value width or a time width.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Bin {
    /// Bin width in the field's unit.
    Width(f64),
    /// Bin width in ns.
    TimeNs(#[ts(type = "number")] i64),
}

/// A field placed on a shelf of a view.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Encoding {
    /// A FieldRef as a string, `@time` for the built-in Time.
    pub field: String,
    #[serde(default)]
    pub aggregate: Option<Aggregate>,
    #[serde(default)]
    pub bin: Option<Bin>,
    #[serde(default)]
    pub time_format: Option<TimeFormat>,
    /// Use the header stamp instead of the receive time.
    #[serde(default)]
    pub use_stamp: bool,
}

/// The shelves of a view.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Encodings {
    #[serde(default)]
    pub x: Option<Encoding>,
    #[serde(default)]
    pub y: Vec<Encoding>,
    #[serde(default)]
    pub color: Option<Encoding>,
    #[serde(default)]
    pub size: Option<Encoding>,
    #[serde(default)]
    pub split: Option<Encoding>,
    #[serde(default)]
    pub tooltip: Vec<Encoding>,
}

/// Method that matches samples of other topics onto the times of the base entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum AlignMethod {
    Previous,
    Nearest,
    Linear,
}

/// Alignment of the topics of a view onto one base entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Align {
    /// An entry name.
    pub base: String,
    pub method: AlignMethod,
    /// Seconds; None uses each matched topic's `hold_s`.
    #[serde(default)]
    pub tolerance_s: Option<f64>,
}

/// The time a view covers: the workspace window, or its own pinned interval.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "scope", rename_all = "snake_case")]
#[ts(export)]
pub enum TimeScope {
    Global,
    Pinned(Interval),
}

/// What a view shows. Saved in workspaces and templates; `spec_version` is checked on read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ViewSpec {
    /// [`ViewSpec::VERSION`].
    pub spec_version: u32,
    pub id: String,
    pub kind: ViewKind,
    pub title: String,
    pub encodings: Encodings,
    #[serde(default)]
    pub align: Option<Align>,
    /// View level conditions, combined (AND) with the workspace conditions.
    #[serde(default)]
    pub filters: Vec<Condition>,
    #[serde(default)]
    pub ignore_workspace_conditions: bool,
    pub time: TimeScope,
    /// Free form settings per view kind, documented in the kind's folder. A missing or null
    /// style reads as `{}`, so the value is always a JSON object as the TS type says.
    #[serde(default = "empty_object", with = "style_object")]
    #[ts(type = "Record<string, unknown>")]
    pub style: serde_json::Value,
}

/// An empty JSON object, the default `style`.
fn empty_object() -> serde_json::Value {
    serde_json::Value::Object(serde_json::Map::new())
}

/// Serde of `style`: written as it is, null read as an empty object. A `with` module, not
/// `deserialize_with`, because ts-rs understands only the former.
mod style_object {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer>(value: &serde_json::Value, s: S) -> Result<S::Ok, S::Error> {
        value.serialize(s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<serde_json::Value, D::Error> {
        let value = serde_json::Value::deserialize(d)?;
        Ok(if value.is_null() {
            super::empty_object()
        } else {
            value
        })
    }
}

/// The entry of a field reference: the text up to the first `.`; None for `@time` and empty text.
fn entry_of(field: &str) -> Option<&str> {
    if field == FieldRef::TIME {
        return None;
    }
    let entry = field.split_once('.').map_or(field, |(entry, _)| entry);
    (!entry.is_empty()).then_some(entry)
}

/// Distinct entries of `fields` in first seen order, `@time` excluded.
fn distinct_entries<'a>(fields: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for entry in fields.into_iter().filter_map(entry_of) {
        if !out.iter().any(|e| e == entry) {
            out.push(entry.to_string());
        }
    }
    out
}

impl ViewSpec {
    /// The version this build writes and reads.
    pub const VERSION: u32 = 1;

    /// The encodings in shelf order: x, y.., color, size, split, tooltip...
    fn encoding_fields(&self) -> impl Iterator<Item = &str> {
        let e = &self.encodings;
        e.x.iter()
            .chain(&e.y)
            .chain(&e.color)
            .chain(&e.size)
            .chain(&e.split)
            .chain(&e.tooltip)
            .map(|enc| enc.field.as_str())
    }

    /// x, y.., color, size, split, tooltip.., then filters (Compare.field; InArea x, y); `@time`
    /// included, duplicates kept.
    pub fn field_refs(&self) -> Vec<String> {
        let filter_fields = self.filters.iter().flat_map(|c| match &c.expr {
            CondExpr::Compare { field, .. } => vec![field.as_str()],
            CondExpr::InArea { x, y, .. } => vec![x.as_str(), y.as_str()],
        });
        self.encoding_fields()
            .chain(filter_fields)
            .map(str::to_string)
            .collect()
    }

    /// Distinct entries of [`field_refs`](Self::field_refs) in first seen order, `@time` excluded.
    pub fn entries(&self) -> Vec<String> {
        let refs = self.field_refs();
        distinct_entries(refs.iter().map(String::as_str))
    }

    /// Same as [`entries`](Self::entries) but only from encodings (filters ignored); drives
    /// "Align on" visibility.
    pub fn encoding_entries(&self) -> Vec<String> {
        distinct_entries(self.encoding_fields())
    }

    /// color's entry; else the Y entry with the highest `TopicInfo.count` (ties: first in Y order,
    /// entries missing from the schema count 0); else x, size, split, tooltip; None without
    /// fields. `@time` is never an entry.
    pub fn default_base_entry(&self, schema: &SessionSchema) -> Option<String> {
        let e = &self.encodings;
        if let Some(entry) = e.color.as_ref().and_then(|c| entry_of(&c.field)) {
            return Some(entry.to_string());
        }
        let count = |entry: &str| {
            schema
                .topics
                .iter()
                .find(|t| t.entry == entry)
                .map_or(0, |t| t.count)
        };
        let mut best: Option<(&str, u64)> = None;
        for entry in e.y.iter().filter_map(|y| entry_of(&y.field)) {
            let n = count(entry);
            if best.is_none_or(|(_, top)| n > top) {
                best = Some((entry, n));
            }
        }
        if let Some((entry, _)) = best {
            return Some(entry.to_string());
        }
        e.x.iter()
            .chain(&e.size)
            .chain(&e.split)
            .chain(&e.tooltip)
            .find_map(|enc| entry_of(&enc.field))
            .map(str::to_string)
    }
}
