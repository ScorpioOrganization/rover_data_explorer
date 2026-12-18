//! `meta.json` of a cached session.

use std::path::Path;

use serde::{Deserialize, Serialize};

use rde_formats::SourceKind;

use crate::stats::TimingConfig;

/// What `meta.json` records about an ingest. It is written last into the staging dir, so a dir
/// with a `meta.json` is a complete cache.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Meta {
    pub cache_version: u32,
    pub ingest_version: u32,
    pub session_name: String,
    /// Path of the session, canonical (`source_path_text`).
    pub source_path: String,
    pub source_kind: SourceKind,
    pub fingerprint: String,
    /// RFC 3339, UTC: when the fingerprint was taken (the ingest started), so the age of the
    /// files this cache holds. Orders the caches of one source (`CacheDir::remove_superseded`).
    pub fingerprinted_at: String,
    /// RFC 3339, UTC: when the cache was complete.
    pub ingested_at: String,
    pub start_ns: i64,
    pub end_ns: i64,
    /// The timing numbers of the ingest (the `timing.*` keys); `CacheDir::status` answers
    /// `Stale` when they differ from the caller's or are missing (a cache from before M3.30).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timing: Option<TimingConfig>,
}

/// The text that names a source in `meta.json` and in the `source_path` arguments of
/// `CacheDir::status` and `CacheDir::remove_superseded`: the canonical path (absolute, no `..`,
/// no symlinks), so a relative CLI path and the server's absolute one match. A path that cannot
/// be resolved is kept as written.
pub fn source_path_text(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .display()
        .to_string()
}
