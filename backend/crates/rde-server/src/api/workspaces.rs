//! Saved workspaces of a session: `<cache>/sessions/<key>/workspaces/<name>.json`.

use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::PathRejection;
use axum::extract::{self, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rde_ingest::{CacheStatus, SessionKey};
use rde_model::{TimeScope, Workspace, parse_workspace};

use super::blocking;
use super::sessions::lookup;
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

/// Longest workspace name.
const MAX_NAME_LEN: usize = 64;

/// Held while a PUT compares the saved revision and writes the new file, so two PUTs based on
/// the same revision cannot both pass the compare. Saves are rare and small: one lock for all.
static SAVE: Mutex<()> = Mutex::new(());

/// The revision of the saved workspace `file`: 0 when there is none, when it has no `revision`
/// (saved by RDE 0.1.0) or cannot be read as JSON (so a deliberate save can replace it).
fn saved_revision(file: &Path) -> Result<u64, std::io::Error> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e),
    };
    Ok(serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("revision").and_then(serde_json::Value::as_u64))
        .unwrap_or(0))
}

/// Whether `name` is a valid workspace name: 1 to 64 characters of `[A-Za-z0-9_-]`.
pub fn valid_workspace_name(name: &str) -> bool {
    (1..=MAX_NAME_LEN).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Key and name of the path; the name is checked before any file name is built from it.
fn key_and_name(
    path: Result<extract::Path<(String, String)>, PathRejection>,
) -> Result<(SessionKey, String), ApiError> {
    let extract::Path((key, name)) = path.map_err(|e| ApiError::bad_request(e.body_text()))?;
    if !valid_workspace_name(&name) {
        return Err(ApiError::bad_workspace_name(&name));
    }
    Ok((SessionKey(key), name))
}

/// Checks that `key` is a session with an ingested cache: workspaces live in the cache, so a
/// session without one has none, and one cannot be saved there (an ingest would drop it).
async fn require_ingested(state: &AppState, key: &SessionKey) -> Result<(), ApiError> {
    let source_path = lookup(state, key).await?;
    let state = state.clone();
    let key = key.clone();
    blocking(move || {
        match state.cache.status(
            &key,
            &source_path,
            &state.config.timing(),
            &state.config.voxel_config(),
        ) {
            CacheStatus::Ingested => Ok(()),
            CacheStatus::Stale => Err(ApiError::stale(&key.0)),
            _ => Err(ApiError::not_ingested(&key.0)),
        }
    })
    .await
}

/// Checks the intervals of a workspace (its window, the pinned time of its views).
fn check_intervals(workspace: &Workspace) -> Result<(), ApiError> {
    if let Some(window) = &workspace.window {
        window.check()?;
    }
    for view in &workspace.views {
        if let TimeScope::Pinned(interval) = &view.time {
            interval.check()?;
        }
    }
    Ok(())
}

/// `GET /api/v1/sessions/{key}/workspaces/{name}`: the saved workspace, `204 No Content` when
/// there is none (a new session has none, which is no error).
pub async fn get(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<(String, String)>, PathRejection>,
) -> Result<Response, ApiError> {
    let (key, name) = key_and_name(path)?;
    require_ingested(&state, &key).await?;
    blocking(move || {
        let file = state
            .cache
            .session(&key)
            .workspaces_dir()
            .join(format!("{name}.json"));
        let text = match std::fs::read_to_string(&file) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(StatusCode::NO_CONTENT.into_response());
            }
            Err(e) => {
                return Err(ApiError::internal(format!(
                    "cannot read workspace {}: {e}",
                    file.display()
                )));
            }
        };
        let workspace = parse_workspace(&text)
            .map_err(|e| ApiError::internal(format!("saved workspace {}: {e}", file.display())))?;
        Ok(Json(workspace).into_response())
    })
    .await
}

/// `PUT /api/v1/sessions/{key}/workspaces/{name}`: saves the workspace (its `name` must be the
/// one of the path) and answers it with its new revision. Its `revision` is the one it was based
/// on: when the saved workspace is at another one (0 for none) the answer is `409
/// workspace_conflict` and nothing is written. Written to a temp file in the same dir and
/// renamed. `409 ingesting` while an ingest of the key is queued or running.
pub async fn put(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<(String, String)>, PathRejection>,
    body: Bytes,
) -> Result<Json<Workspace>, ApiError> {
    let (key, name) = key_and_name(path)?;
    let text = std::str::from_utf8(&body)
        .map_err(|e| ApiError::invalid_request(format!("request body: {e}")))?;
    let workspace = parse_workspace(text)?;
    if workspace.name != name {
        return Err(ApiError::invalid_request(format!(
            "the workspace is named {:?}, the path {name:?}",
            workspace.name
        )));
    }
    check_intervals(&workspace)?;
    // An ingest of the key replaces the cache dir at its end; a file written meanwhile could
    // land in the dir it is about to swap.
    if state.queue.progress(&key).is_some() {
        return Err(ApiError::ingesting(&key.0));
    }
    require_ingested(&state, &key).await?;
    // The lookup may have waited; an ingest posted meanwhile wins.
    if state.queue.progress(&key).is_some() {
        return Err(ApiError::ingesting(&key.0));
    }
    blocking(move || {
        let mut workspace = workspace;
        let dir = state.cache.session(&key).workspaces_dir();
        let file = dir.join(format!("{name}.json"));
        let _save = SAVE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let saved = saved_revision(&file).map_err(|e| {
            ApiError::internal(format!("cannot read workspace {}: {e}", file.display()))
        })?;
        if workspace.revision != saved {
            return Err(ApiError::workspace_conflict(
                &name,
                saved,
                workspace.revision,
            ));
        }
        workspace.revision = saved + 1;
        let json = serde_json::to_vec_pretty(&workspace)
            .map_err(|e| ApiError::internal(format!("workspace {name}: {e}")))?;
        let write = || -> std::io::Result<()> {
            std::fs::create_dir_all(&dir)?;
            let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
            temp.write_all(&json)?;
            temp.as_file().sync_all()?;
            temp.persist(&file).map_err(|e| e.error)?;
            Ok(())
        };
        write().map_err(|e| {
            ApiError::internal(format!(
                "cannot save workspace {name} in {}: {e}",
                dir.display()
            ))
        })?;
        Ok(Json(workspace))
    })
    .await
}

/// `GET` or `PUT /api/v1/sessions/{key}/workspaces/` (an empty name): `400 bad_workspace_name`.
pub async fn empty_name(_principal: Principal) -> ApiError {
    ApiError::bad_workspace_name("")
}
