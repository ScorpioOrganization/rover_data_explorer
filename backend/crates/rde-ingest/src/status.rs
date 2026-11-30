//! Where the cache of a session stands.

use std::fs;

pub use rde_model::CacheStatus;

use crate::cache::{CACHE_VERSION, CacheDir, INGEST_VERSION};
use crate::key::{SessionKey, has_name, sanitized_name};

/// Text of `Failed` when the failure record cannot be read.
const UNREADABLE_FAILURE: &str = "unreadable failure record";

/// The two version numbers of a `meta.json`, `None` when it is unreadable or lacks them. The
/// rest of the file is not parsed: a cache of an older layout is stale, not an error.
fn versions(text: &str) -> Option<(u64, u64)> {
    let json: serde_json::Value = serde_json::from_str(text).ok()?;
    Some((
        json.get("cache_version")?.as_u64()?,
        json.get("ingest_version")?.as_u64()?,
    ))
}

impl CacheDir {
    /// Status of the session `key` (`session_name` is the name of the source; the key already
    /// holds it, so only the key is looked at).
    ///
    /// 1. `<key>/meta.json` exists: `Ingested` when `cache_version` and `ingest_version` are the
    ///    current ones, else `Stale`.
    /// 2. `<key>.failed.json` exists: `Failed`.
    /// 3. A sibling `<same name>-<other 12 hex>/meta.json` exists: `Stale` (the source changed
    ///    since that ingest).
    /// 4. Else `NotIngested`.
    ///
    /// `Ingesting` is never returned here; the server knows which ingests run.
    pub fn status(&self, key: &SessionKey, _session_name: &str) -> CacheStatus {
        if let Ok(text) = fs::read_to_string(self.session(key).meta_path()) {
            return match versions(&text) {
                Some((cache, ingest))
                    if cache == u64::from(CACHE_VERSION) && ingest == u64::from(INGEST_VERSION) =>
                {
                    CacheStatus::Ingested
                }
                _ => CacheStatus::Stale,
            };
        }
        if let Ok(text) = fs::read_to_string(self.failed_path(key)) {
            let reason = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|json| json.get("reason")?.as_str().map(str::to_owned))
                .unwrap_or_else(|| UNREADABLE_FAILURE.to_string());
            return CacheStatus::Failed { reason };
        }
        if self.has_sibling(key) {
            return CacheStatus::Stale;
        }
        CacheStatus::NotIngested
    }

    /// Whether another key of the same sanitized name has a `meta.json`.
    fn has_sibling(&self, key: &SessionKey) -> bool {
        let Some(name) = sanitized_name(key) else {
            return false;
        };
        let Ok(entries) = fs::read_dir(self.sessions_dir()) else {
            return false;
        };
        entries.flatten().any(|entry| {
            entry.file_name().to_str().is_some_and(|candidate| {
                candidate != key.0
                    && has_name(candidate, name)
                    && entry.path().join("meta.json").is_file()
            })
        })
    }
}
