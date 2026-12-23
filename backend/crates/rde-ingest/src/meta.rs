//! `meta.json` of a cached session.

use std::path::Path;

use serde::{Deserialize, Serialize};

use rde_formats::{Manifest, SourceKind};
use rde_voxels::VoxelConfig;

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
    /// The `voxels.*` settings the voxel caches were built with; `None` in a session without a
    /// voxel entry. `CacheDir::status` answers `Stale` when they differ from the caller's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voxels: Option<VoxelSettings>,
    /// What the session manifest says about the recorder; `None` without a readable manifest
    /// (formats v1 to v3) and in caches from before M4.9.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorder: Option<RecorderMeta>,
}

/// [`rde_voxels::VoxelConfig`] as `meta.json` records it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoxelSettings {
    pub keyframe_period_s: f64,
    pub keyframe_changed_blocks: u64,
    pub lod_levels: Vec<f64>,
    pub coverage_cell_m: f64,
}

impl From<&VoxelConfig> for VoxelSettings {
    fn from(config: &VoxelConfig) -> Self {
        Self {
            keyframe_period_s: config.keyframe_period_s,
            keyframe_changed_blocks: config.keyframe_changed_blocks,
            lod_levels: config.lod_levels.clone(),
            coverage_cell_m: config.coverage_cell_m,
        }
    }
}

/// The recorder of a session, from its manifest (format v4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecorderMeta {
    /// Git revision of the rover software, `unknown` when the build did not give it.
    pub revision: String,
    pub hostname: String,
    /// RFC 3339, UTC, milliseconds.
    pub start_time_utc: String,
    pub timezone: String,
    pub utc_offset_s: i32,
}

impl From<&Manifest> for RecorderMeta {
    fn from(manifest: &Manifest) -> Self {
        Self {
            revision: manifest.recorder_revision.clone(),
            hostname: manifest.rover_hostname.clone(),
            start_time_utc: manifest
                .start_time_utc
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            timezone: manifest.timezone.clone(),
            utc_offset_s: manifest.utc_offset_s,
        }
    }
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
