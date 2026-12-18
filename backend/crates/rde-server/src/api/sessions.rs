//! The sessions API: list, ingest, schema and report.

use std::collections::BTreeSet;
use std::path::Path;

use axum::Json;
use axum::extract::rejection::PathRejection;
use axum::extract::{self, State};
use axum::http::StatusCode;
use rde_formats::{ReadReport, SessionCandidate, SourceKind, SourceWarning, pick_notes};
use rde_ingest::{CacheStatus, IngestReport, SessionKey, entry_warnings};
use rde_model::{SessionSchema, SessionSummary, SessionWarning};
use rde_schema::{ResolvedBy, Role};
use serde::de::DeserializeOwned;

use super::blocking;
use crate::error::ApiError;
use crate::principal::Principal;
use crate::sessions_index::IndexedSession;
use crate::state::AppState;

/// Format id of the first recorder version; any entry in it adds `old_format`.
const OLD_FORMAT: &str = "rdm-yaml-v1";

/// Adds `count` occurrences of `(code, detail)`: a warning with the same code and detail grows,
/// else a new one is appended.
fn merge(warnings: &mut Vec<SessionWarning>, code: &str, detail: &str, count: u32) {
    if count == 0 {
        return;
    }
    match warnings
        .iter_mut()
        .find(|w| w.code == code && w.detail == detail)
    {
        Some(w) => w.count = w.count.saturating_add(count),
        None => warnings.push(SessionWarning {
            code: code.to_owned(),
            count,
            detail: detail.to_owned(),
        }),
    }
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}

/// The schema and report of an ingested session; `None` (with a log line) when either cannot be
/// read.
fn ingested_files(state: &AppState, key: &SessionKey) -> Option<(SessionSchema, IngestReport)> {
    let cache = state.cache.session(key);
    let files = read_json::<SessionSchema>(&cache.schema_path())
        .and_then(|schema| Ok((schema, read_json::<IngestReport>(&cache.report_path())?)));
    match files {
        Ok(files) => Some(files),
        Err(e) => {
            tracing::warn!(session = %key.0, "cannot read the cache files: {e}");
            None
        }
    }
}

/// The summary of one session of the index.
fn summary(state: &AppState, session: &IndexedSession) -> SessionSummary {
    let key = &session.key;
    let info = &session.candidate.info;
    let cache_status = state.cache.status(
        key,
        &rde_ingest::source_path_text(&info.path),
        &state.config.timing(),
    );
    let status = match state.queue.progress(key) {
        Some(progress) => CacheStatus::Ingesting { progress },
        None => cache_status.clone(),
    };

    let mut warnings = Vec::new();
    for warning in &session.candidate.warnings {
        match warning {
            SourceWarning::LeftoverDirectory { dir } => {
                merge(&mut warnings, "leftover_directory", dir, 1);
            }
        }
    }
    let contains_zst = session
        .entries
        .as_ref()
        .map(|entries| entries.iter().any(|e| e.path.ends_with(".zst")));
    let mut summary = SessionSummary {
        key: key.clone(),
        name: info.name.clone(),
        kind: info.kind,
        size_bytes: info.size_bytes,
        start_local: info.start_local,
        status,
        warnings: Vec::new(),
        relative_path: session.candidate.relative_path.clone(),
        duration_s: None,
        formats: Vec::new(),
        contains_zst,
        topic_count: None,
        has_voxels: None,
        is_sample: session.is_sample,
    };

    // A cache of the current ingest version holds the facts; it stays valid while the session
    // is ingested again.
    let ingested = if cache_status == CacheStatus::Ingested {
        ingested_files(state, key)
    } else {
        None
    };
    match ingested {
        Some((schema, report)) => {
            for entry in &report.entries {
                for w in &entry.warnings {
                    merge(&mut warnings, &w.code, &w.detail, w.count);
                }
            }
            let old = schema
                .topics
                .iter()
                .filter(|t| t.format == OLD_FORMAT)
                .count();
            merge(
                &mut warnings,
                "old_format",
                "",
                u32::try_from(old).unwrap_or(u32::MAX),
            );
            for topic in &schema.topics {
                if topic.resolved_by == ResolvedBy::Unresolved {
                    merge(&mut warnings, "unresolved_type", &topic.entry, 1);
                }
            }
            summary.duration_s = Some((schema.end_ns - schema.start_ns) as f64 / 1e9);
            summary.formats = schema
                .topics
                .iter()
                // A topic whose entry could not be read has no format ("").
                .filter(|t| !t.format.is_empty())
                .map(|t| t.format.clone())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            summary.topic_count = Some(u32::try_from(schema.topics.len()).unwrap_or(u32::MAX));
            // An archive is not listed before ingest; its report names the files read.
            if info.kind == SourceKind::TarXz {
                summary.contains_zst =
                    Some(report.entries.iter().any(|e| e.file.ends_with(".zst")));
            }
            summary.has_voxels = Some(schema.topics.iter().any(|t| {
                t.fields
                    .iter()
                    .chain(t.children.iter().flat_map(|c| c.fields.iter()))
                    .any(|f| f.role == Some(Role::VoxelStream))
            }));
        }
        None => {
            // Before ingest only a directory's file names are known: the pick notes,
            // mapped by the ingest's own function with an empty read result.
            if let Some(entries) = &session.entries
                && info.kind == SourceKind::Dir
            {
                let notes = pick_notes(entries);
                let empty = Ok(ReadReport {
                    records: 0,
                    warnings: Vec::new(),
                });
                let names: BTreeSet<&str> = entries.iter().map(|e| e.entry_name.as_str()).collect();
                for name in names {
                    for w in entry_warnings(&empty, &notes, name) {
                        merge(&mut warnings, &w.code, &w.detail, w.count);
                    }
                }
            }
        }
    }
    summary.warnings = warnings;
    summary
}

/// `GET /api/v1/sessions`: every session of the data dir, sorted by `relative_path`, then the
/// sample session. Rebuilds the session index.
pub async fn list(
    _principal: Principal,
    State(state): State<AppState>,
) -> Result<Json<Vec<SessionSummary>>, ApiError> {
    let summaries = blocking(move || {
        let config = &state.config;
        let sessions = state
            .sessions
            .rebuild(&config.data_dir, config.sample_dir.as_deref())?;
        Ok(sessions.iter().map(|s| summary(&state, s)).collect())
    })
    .await?;
    Ok(Json(summaries))
}

/// The key of the path; a path that cannot be decoded is `400 bad_request`.
pub(super) fn key_of(
    path: Result<extract::Path<String>, PathRejection>,
) -> Result<SessionKey, ApiError> {
    path.map(|extract::Path(key)| SessionKey(key))
        .map_err(|e| ApiError::bad_request(e.body_text()))
}

/// The session of `key` (rebuilding the index once on a miss), `404 session_not_found` when
/// there is none.
pub(super) async fn lookup_candidate(
    state: &AppState,
    key: &SessionKey,
) -> Result<SessionCandidate, ApiError> {
    let state = state.clone();
    let key = key.clone();
    blocking(move || {
        let config = &state.config;
        state
            .sessions
            .lookup(&config.data_dir, config.sample_dir.as_deref(), &key)
    })
    .await
}

/// Checks that `key` is a session (rebuilding the index once on a miss); returns the path of its
/// source as `meta.json` records it.
pub(super) async fn lookup(state: &AppState, key: &SessionKey) -> Result<String, ApiError> {
    lookup_candidate(state, key)
        .await
        .map(|candidate| rde_ingest::source_path_text(&candidate.info.path))
}

/// `POST /api/v1/sessions/{key}/ingest`: queues the ingest, `202` with an empty body.
pub async fn ingest(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let key = key_of(path)?;
    lookup(&state, &key).await?;
    state.queue.submit(&state, key)?;
    Ok(StatusCode::ACCEPTED)
}

/// A JSON file of the cache of an ingested session: `409 not_ingested` or `409 stale` otherwise.
async fn cache_file<T>(
    state: AppState,
    path: Result<extract::Path<String>, PathRejection>,
    file: fn(&rde_ingest::SessionCache) -> std::path::PathBuf,
) -> Result<Json<T>, ApiError>
where
    T: DeserializeOwned + Send + 'static,
{
    let key = key_of(path)?;
    read_cache_file(state, key, file).await.map(Json)
}

/// `cache_file` of a known key, without the JSON answer around it.
async fn read_cache_file<T>(
    state: AppState,
    key: SessionKey,
    file: fn(&rde_ingest::SessionCache) -> std::path::PathBuf,
) -> Result<T, ApiError>
where
    T: DeserializeOwned + Send + 'static,
{
    let source_path = lookup(&state, &key).await?;
    blocking(move || {
        match state
            .cache
            .status(&key, &source_path, &state.config.timing())
        {
            CacheStatus::Ingested => {}
            CacheStatus::Stale => return Err(ApiError::stale(&key.0)),
            _ => return Err(ApiError::not_ingested(&key.0)),
        }
        let path = file(&state.cache.session(&key));
        read_json(&path).map_err(|e| {
            if path.exists() {
                ApiError::internal(e)
            } else {
                // The status was read a moment ago; a commit (between its two renames) or a
                // removal took the dir away since.
                ApiError::not_ingested(&key.0)
            }
        })
    })
    .await
}

/// The schema of an ingested session, with the errors of `GET .../schema`.
pub(super) async fn schema_of(state: AppState, key: SessionKey) -> Result<SessionSchema, ApiError> {
    read_cache_file(state, key, rde_ingest::SessionCache::schema_path).await
}

/// `GET /api/v1/sessions/{key}/schema`: the `SessionSchema` of an ingested session.
pub async fn schema(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
) -> Result<Json<SessionSchema>, ApiError> {
    cache_file(state, path, rde_ingest::SessionCache::schema_path).await
}

/// `GET /api/v1/sessions/{key}/report`: the `IngestReport` of an ingested session.
pub async fn report(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
) -> Result<Json<IngestReport>, ApiError> {
    cache_file(state, path, rde_ingest::SessionCache::report_path).await
}
