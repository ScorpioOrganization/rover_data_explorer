//! Workspaces: the saved state of a session's views, conditions and time window, also used for
//! templates.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::condition::{Condition, Interval};
use crate::error::ModelError;
use crate::template::TemplateMeta;
use crate::view::ViewSpec;

/// A saved workspace (or a template, with `session_key` None).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Workspace {
    /// [`Workspace::VERSION`].
    pub workspace_version: u32,
    /// `[A-Za-z0-9_-]{1,64}`; the autosave is named `default`.
    pub name: String,
    /// None for templates.
    #[serde(default)]
    pub session_key: Option<String>,
    /// The dockview serialized layout.
    #[serde(default)]
    #[ts(type = "unknown")]
    pub layout: serde_json::Value,
    #[serde(default)]
    pub views: Vec<ViewSpec>,
    #[serde(default)]
    pub conditions: Vec<Condition>,
    #[serde(default)]
    pub window: Option<Interval>,
    #[serde(default)]
    #[ts(type = "number | null")]
    pub playhead_ns: Option<i64>,
    /// Revision of a saved workspace, owned by the server: a GET answers the saved one (0 for a
    /// file saved before workspaces had one), a PUT sends the revision it was based on (0: no
    /// saved workspace seen) and gets the new one back. 0 in templates and exported files.
    #[serde(default)]
    #[ts(type = "number")]
    pub revision: u64,
    /// Set in template files only: what makes the workspace a template (see
    /// `docs/templates.md`). Missing in saved workspaces; never written when None.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub template: Option<TemplateMeta>,
}

impl Workspace {
    /// The version this build writes and reads.
    pub const VERSION: u32 = 1;
}

fn invalid(e: serde_json::Error) -> ModelError {
    ModelError::InvalidRequest(e.to_string())
}

/// The version number `key` of a JSON object, when it holds one. The version is read before the
/// typed parse, so a file of another version reports `UnsupportedVersion` even when its shape
/// changed.
fn version_of(value: &serde_json::Value, key: &str) -> Option<u32> {
    value
        .get(key)?
        .as_u64()
        .map(|v| u32::try_from(v).unwrap_or(u32::MAX))
}

fn check_version(
    value: &serde_json::Value,
    key: &str,
    what: &'static str,
    expected: u32,
) -> Result<(), ModelError> {
    match version_of(value, key) {
        Some(found) if found != expected => Err(ModelError::UnsupportedVersion { what, found }),
        _ => Ok(()),
    }
}

fn typed<T: DeserializeOwned>(value: serde_json::Value) -> Result<T, ModelError> {
    serde_json::from_value(value).map_err(invalid)
}

/// Parses a workspace: `workspace_version` and every view's `spec_version` must be 1
/// (`UnsupportedVersion`), malformed JSON is `InvalidRequest`. Unknown fields are ignored.
pub fn parse_workspace(json: &str) -> Result<Workspace, ModelError> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(invalid)?;
    check_version(&value, "workspace_version", "workspace", Workspace::VERSION)?;
    if let Some(views) = value.get("views").and_then(serde_json::Value::as_array) {
        for view in views {
            check_version(view, "spec_version", "view", ViewSpec::VERSION)?;
        }
    }
    typed(value)
}

/// Parses a single view: `spec_version` must be 1 (`UnsupportedVersion`), malformed JSON is
/// `InvalidRequest`. Unknown fields are ignored.
pub fn parse_view_spec(json: &str) -> Result<ViewSpec, ModelError> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(invalid)?;
    check_version(&value, "spec_version", "view", ViewSpec::VERSION)?;
    typed(value)
}
