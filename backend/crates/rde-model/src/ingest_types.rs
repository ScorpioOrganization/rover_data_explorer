//! Types of the ingest that cross the API; `rde-ingest` re-exports them.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::SessionWarning;

/// Cache key of a session: the sanitized session name plus the first 12 hex digits of its
/// fingerprint. Serializes as the string.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SessionKey(pub String);

impl SessionKey {
    /// Characters outside `[A-Za-z0-9_-]` of the name become `_`, then `-` and the first 12
    /// characters of the fingerprint (hex) follow.
    pub fn new(session_name: &str, fingerprint: &str) -> Self {
        let name: String = session_name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let short: String = fingerprint.chars().take(12).collect();
        SessionKey(format!("{name}-{short}"))
    }
}

/// Where the cache of a session stands.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum CacheStatus {
    NotIngested,
    Ingesting {
        progress: f32,
    },
    Ingested,
    Stale,
    /// The last ingest failed. `code` is a stable error code (`errors.<code>` in the UI, see
    /// `IngestError::code`); `reason` is the error text, for logs and diagnostics only.
    Failed {
        code: String,
        reason: String,
    },
}

/// Progress message of a running ingest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum IngestEvent {
    /// The ingest began.
    Started {
        /// Number of entries to read; 0 = not known yet (archives: the entries are known only
        /// after the single pass over the archive, which is the reading itself).
        entries: u32,
    },
    EntryDone {
        entry: String,
        #[ts(type = "number")]
        records: u64,
    },
    Warning {
        entry: String,
        warning: SessionWarning,
    },
    Progress {
        fraction: f32,
    },
    Finished {
        ok: bool,
    },
}

/// What one entry of a session gave.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EntryReport {
    pub entry: String,
    /// The file that was read, relative to the session (`robot_pose.yaml.zst`, or the backup
    /// file); tells whether an archive holds `.zst` files.
    pub file: String,
    pub format: String,
    #[ts(type = "number")]
    pub records: u64,
    pub warnings: Vec<SessionWarning>,
}

/// Result of an ingest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IngestReport {
    pub session_key: SessionKey,
    pub entries: Vec<EntryReport>,
    pub seconds: f64,
}
