//! Requests and results of the query, conditions, export and record endpoints.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::condition::{Condition, Interval};
use crate::error::ModelError;
use crate::view::ViewSpec;

/// Id of the result that holds the time kept by the conditions: the intersection of the `Only`
/// conditions minus the union of the `Exclude` conditions.
pub const KEEP_ID: &str = "@keep";
/// Id of the result that holds the highlighted time: the intersection of the `Highlight`
/// conditions inside the kept time.
pub const HIGHLIGHT_ID: &str = "@highlight";

/// The largest `pixel_width` a query accepts.
const MAX_PIXEL_WIDTH: u32 = 10_000;

/// A query of one view over a time window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct QueryRequest {
    pub view: ViewSpec,
    pub window: Interval,
    /// Width of the plot in pixels; drives downsampling.
    pub pixel_width: u32,
    /// The workspace conditions.
    #[serde(default)]
    pub conditions: Vec<Condition>,
}

impl QueryRequest {
    /// `UnsupportedVersion` unless the view's `spec_version` is 1; `InvalidRequest` for an empty
    /// window or a `pixel_width` outside 1..=10000.
    pub fn validate(&self) -> Result<(), ModelError> {
        if self.view.spec_version != ViewSpec::VERSION {
            return Err(ModelError::UnsupportedVersion {
                what: "view",
                found: u64::from(self.view.spec_version),
            });
        }
        self.window.check()?;
        if !(1..=MAX_PIXEL_WIDTH).contains(&self.pixel_width) {
            return Err(ModelError::InvalidRequest(format!(
                "pixel_width {} outside 1..={MAX_PIXEL_WIDTH}",
                self.pixel_width
            )));
        }
        Ok(())
    }
}

/// Evaluation of conditions over a time window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConditionsRequest {
    #[serde(default)]
    pub conditions: Vec<Condition>,
    pub window: Interval,
}

/// Why a condition could not be evaluated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConditionError {
    /// Error code as in an error response, for example `unknown_field`.
    pub code: String,
    /// English detail for the log and the developer; the UI shows the text of `code`.
    pub message: String,
}

/// The matched time of one condition, or of `KEEP_ID` / `HIGHLIGHT_ID`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConditionResult {
    pub id: String,
    #[serde(default)]
    pub intervals: Vec<Interval>,
    /// Set when the condition could not be evaluated; `intervals` is empty then. Never set on
    /// `@keep` and `@highlight`, which combine the conditions that did not fail.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ConditionError>,
}

/// File format of an export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ExportFormat {
    Csv,
    Json,
    Parquet,
}

/// Export of a view's data.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ExportRequest {
    pub request: QueryRequest,
    pub format: ExportFormat,
}

/// One record of an entry as a value tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecordTree {
    pub entry: String,
    #[ts(type = "number")]
    pub row: u64,
    #[ts(type = "number")]
    pub t_ns: i64,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub stamp_ns: Option<i64>,
    /// `TopicInfo.format`.
    pub format: String,
    #[ts(type = "unknown")]
    pub value: serde_json::Value,
}
