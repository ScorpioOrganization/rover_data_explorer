//! Where the cache of a session stands.

use std::fs;

pub use rde_model::CacheStatus;
use rde_voxels::VoxelConfig;

use crate::cache::{CACHE_VERSION, CacheDir, INGEST_VERSION};
use crate::key::{SessionKey, has_name, sanitized_name};
use crate::meta::VoxelSettings;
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

/// Whether the `voxels` of a `meta.json` fit `voxels`: a session without a voxel entry records
/// none and fits any.
fn voxels_fit(text: &str, voxels: &VoxelConfig) -> bool {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    json.get("voxels").is_none_or(|recorded| {
        serde_json::from_value::<VoxelSettings>(recorded.clone())
            .is_ok_and(|recorded| recorded == VoxelSettings::from(voxels))
    })
}

/// The entry names of the sessions dir of a cache, read once (`CacheDir::listing`) so the
/// status of many keys (`GET /sessions`) does not read the dir once per key.
#[derive(Debug, Clone, Default)]
pub struct CacheListing(Vec<String>);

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
    ///    current ones, its `timing` equals `timing` (the caller's `timing.*` keys) and, in a
    ///    session with a voxel entry, its `voxels` equals `voxels` (the `voxels.*` keys). Else the
    ///    cache is out of date: `Failed` when `<key>.failed.json` exists (ingesting it again
    ///    failed; a commit removes the record), else `Stale`. The CLI and a server with other
    ///    timing keys re-ingest instead of reading a cache that means something else.
    /// 2. No `meta.json`, but `<key>.failed.json` exists: `Failed`.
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
        voxels: &VoxelConfig,
    ) -> CacheStatus {
        self.status_with(None, key, source_path, timing, voxels)
    }

    /// The entry names of the sessions dir now; empty when it cannot be read.
    pub fn listing(&self) -> CacheListing {
        let names = fs::read_dir(self.sessions_dir())
            .map(|entries| {
                entries
                    .flatten()
                    .filter_map(|entry| entry.file_name().to_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        CacheListing(names)
    }

    /// `status`, with the siblings (step 3) looked up in `listing` instead of a new read of the
    /// sessions dir. The files of `key` itself are read as in `status`.
    pub fn status_in(
        &self,
        listing: &CacheListing,
        key: &SessionKey,
        source_path: &str,
        timing: &TimingConfig,
        voxels: &VoxelConfig,
    ) -> CacheStatus {
        self.status_with(Some(listing), key, source_path, timing, voxels)
    }

    fn status_with(
        &self,
        listing: Option<&CacheListing>,
        key: &SessionKey,
        source_path: &str,
        timing: &TimingConfig,
        voxels: &VoxelConfig,
    ) -> CacheStatus {
        if let Ok(text) = fs::read_to_string(self.session(key).meta_path()) {
            return match versions(&text) {
                Some((cache, ingest))
                    if cache == u64::from(CACHE_VERSION)
                        && ingest == u64::from(INGEST_VERSION)
                        && timing_of(&text).as_ref() == Some(timing)
                        && voxels_fit(&text, voxels) =>
                {
                    CacheStatus::Ingested
                }
                _ => self.failure(key).unwrap_or(CacheStatus::Stale),
            };
        }
        if let Some(failed) = self.failure(key) {
            return failed;
        }
        let has_sibling = match listing {
            Some(listing) => !self.siblings_in(&listing.0, key, source_path).is_empty(),
            None => !self.siblings(key, source_path).is_empty(),
        };
        if has_sibling {
            return CacheStatus::Stale;
        }
        CacheStatus::NotIngested
    }

    /// `Failed` as `<key>.failed.json` records it, `None` without a record.
    fn failure(&self, key: &SessionKey) -> Option<CacheStatus> {
        let text = fs::read_to_string(self.failed_path(key)).ok()?;
        let json = serde_json::from_str::<serde_json::Value>(&text).ok();
        let field = |name: &str| {
            json.as_ref()
                .and_then(|json| json.get(name)?.as_str().map(str::to_owned))
        };
        Some(CacheStatus::Failed {
            code: field("code").unwrap_or_else(|| UNKNOWN_FAILURE_CODE.to_string()),
            reason: field("reason").unwrap_or_else(|| UNREADABLE_FAILURE.to_string()),
        })
    }

    /// The other keys of the same sanitized name whose `meta.json` has this `source_path`:
    /// caches of earlier versions of the same session.
    pub(crate) fn siblings(&self, key: &SessionKey, source_path: &str) -> Vec<SessionKey> {
        self.siblings_in(&self.listing().0, key, source_path)
    }

    /// `siblings` among the entry names `names` of the sessions dir.
    fn siblings_in(
        &self,
        names: &[String],
        key: &SessionKey,
        source_path: &str,
    ) -> Vec<SessionKey> {
        let Some(name) = sanitized_name(key) else {
            return Vec::new();
        };
        names
            .iter()
            .filter(|candidate| **candidate != key.0 && has_name(candidate, name))
            .filter_map(|candidate| {
                let meta = self.sessions_dir().join(candidate).join("meta.json");
                let text = fs::read_to_string(meta).ok()?;
                (source_path_of(&text)? == source_path).then(|| SessionKey(candidate.clone()))
            })
            .collect()
    }
}
