//! Types of the HTTP API and the events WebSocket. JSON shapes: docs/api.md.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ingest_types::{CacheStatus, IngestEvent, SessionKey};

/// Something worth telling the user about a session. The UI translates
/// `sessions.warning.<code>`; `detail` is machine readable and never shown as it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionWarning {
    pub code: String,
    /// Number of occurrences.
    pub count: u32,
    pub detail: String,
}

/// One row of the session list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionSummary {
    pub key: SessionKey,
    pub name: String,
    pub kind: rde_formats::SourceKind,
    #[ts(type = "number")]
    pub size_bytes: u64,
    pub start_local: Option<chrono::NaiveDateTime>,
    pub status: CacheStatus,
    pub warnings: Vec<SessionWarning>,
    pub relative_path: String,
    pub duration_s: Option<f64>,
    pub formats: Vec<String>,
    pub contains_zst: Option<bool>,
    pub topic_count: Option<u32>,
    pub has_voxels: Option<bool>,
    /// The synthetic sample session of the image, not a session of the data dir.
    #[serde(default)]
    pub is_sample: bool,
}

/// A message of the events WebSocket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventMessage {
    pub session_key: SessionKey,
    pub event: IngestEvent,
}
