//! Where the cache of a session stands.

use std::fs;

pub use rde_model::CacheStatus;

use crate::cache::{CACHE_VERSION, CacheDir, INGEST_VERSION};
use crate::key::{SessionKey, has_name, sanitized_name};
use crate::stats::TimingConfig;

/// Text of `Failed` when the failure record cannot be read.
const UNREADABLE_FAILURE: &str = "unreadable failure record";

/// Code of `Failed` when the failure record has none (written before codes existed) or cannot
/// be read.
const UNKNOWN_FAILURE_CODE: &str = "internal";

/// The two version numbers of a `meta.json`, `None` when it is unreadable or lacks them. The
/// rest of the file is not parsed: a cache of an older layout is stale, not an error.
fn versions(text: &str) -> Option<(u64, u64)> {
    let json: serde_json::Value = serde_json::from_str(text).ok()?;
    Some((
        json.get("cache_version")?.as_u64()?,
        json.get("ingest_version")?.as_u64()?,
    ))
}

/// `timing` of a `meta.json`, `None` when it is missing or unreadable.
fn timing_of(text: &str) -> Option<TimingConfig> {
    let json: serde_json::Value = serde_json::from_str(text).ok()?;
    serde_json::from_value(json.get("timing")?.clone()).ok()
}

/// `source_path` of a `meta.json`, `None` when it is unreadable or lacks it.
fn source_path_of(text: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(text).ok()?;
    Some(json.get("source_path")?.as_str()?.to_owned())
}

impl CacheDir {
    /// Status of the session `key`, whose source is at `source_path` (as the ingest records it
    /// in `meta.json`: `source_path_text` of `SourceInfo::path`).
    ///
    /// 1. `<key>/meta.json` exists: `Ingested` when `cache_version` and `ingest_version` are the
    ///    current ones and its `timing` equals `timing` (the caller's `timing.*` keys), else
    ///    `Stale`: the CLI and a server with other timing keys re-ingest instead of reading a
    ///    cache that means something else.
    /// 2. `<key>.failed.json` exists: `Failed`.
    /// 3. A sibling `<same name>-<other 12 hex>/meta.json` with the same `source_path` exists:
    ///    `Stale` (the source changed since that ingest). A session of the same name in another
    ///    folder of the data dir is not a sibling.
    /// 4. Else `NotIngested`.
    ///
    /// `Ingesting` is never returned here; the server knows which ingests run.
    pub fn status(
        &self,
        key: &SessionKey,
        source_path: &str,
        timing: &TimingConfig,
    ) -> CacheStatus {
        if let Ok(text) = fs::read_to_string(self.session(key).meta_path()) {
            return match versions(&text) {
                Some((cache, ingest))
                    if cache == u64::from(CACHE_VERSION)
                        && ingest == u64::from(INGEST_VERSION)
                        && timing_of(&text).as_ref() == Some(timing) =>
                {
                    CacheStatus::Ingested
                }
                _ => CacheStatus::Stale,
            };
        }
        if let Ok(text) = fs::read_to_string(self.failed_path(key)) {
            let json = serde_json::from_str::<serde_json::Value>(&text).ok();
            let field = |name: &str| {
                json.as_ref()
                    .and_then(|json| json.get(name)?.as_str().map(str::to_owned))
            };
            return CacheStatus::Failed {
                code: field("code").unwrap_or_else(|| UNKNOWN_FAILURE_CODE.to_string()),
                reason: field("reason").unwrap_or_else(|| UNREADABLE_FAILURE.to_string()),
            };
        }
        if !self.siblings(key, source_path).is_empty() {
            return CacheStatus::Stale;
        }
        CacheStatus::NotIngested
    }

    /// The other keys of the same sanitized name whose `meta.json` has this `source_path`:
    /// caches of earlier versions of the same session.
    pub(crate) fn siblings(&self, key: &SessionKey, source_path: &str) -> Vec<SessionKey> {
        let Some(name) = sanitized_name(key) else {
            return Vec::new();
        };
        let Ok(entries) = fs::read_dir(self.sessions_dir()) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter_map(|entry| {
                let candidate = entry.file_name().to_str()?.to_owned();
                if candidate == key.0 || !has_name(&candidate, name) {
                    return None;
                }
                let text = fs::read_to_string(entry.path().join("meta.json")).ok()?;
                (source_path_of(&text)? == source_path).then_some(SessionKey(candidate))
            })
            .collect()
    }
}
