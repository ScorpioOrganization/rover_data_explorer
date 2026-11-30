//! `meta.json` of a cached session.

use serde::{Deserialize, Serialize};

use rde_formats::SourceKind;

/// What `meta.json` records about an ingest. It is written last into the staging dir, so a dir
/// with a `meta.json` is a complete cache.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Meta {
    pub cache_version: u32,
    pub ingest_version: u32,
    pub session_name: String,
    /// Path of the session as given to the ingest.
    pub source_path: String,
    pub source_kind: SourceKind,
    pub fingerprint: String,
    /// RFC 3339, UTC.
    pub ingested_at: String,
    pub start_ns: i64,
    pub end_ns: i64,
}
