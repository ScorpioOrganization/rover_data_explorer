//! `DELETE /api/v1/sessions/{key}/cache`: removes the cache of a session.

use axum::extract::rejection::PathRejection;
use axum::extract::{self, State};
use axum::http::StatusCode;

use super::blocking;
use super::sessions::{key_of, lookup};
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

/// Removes `<cache>/sessions/<key>/` (saved workspaces included) and `<key>.failed.json`,
/// nothing else: `204`. `409 ingesting` while an ingest of the key is queued or running,
/// `404 session_not_found` for an unknown key. The query pool of the key is dropped first.
pub async fn remove(
    _principal: Principal,
    State(state): State<AppState>,
    path: Result<extract::Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let key = key_of(path)?;
    if state.queue.progress(&key).is_some() {
        return Err(ApiError::ingesting(&key.0));
    }
    lookup(&state, &key).await?;
    // The lookup may have waited; an ingest posted meanwhile wins.
    if state.queue.progress(&key).is_some() {
        return Err(ApiError::ingesting(&key.0));
    }
    state.queries.evict(&key);
    blocking(move || {
        state
            .cache
            .remove(&key)
            .map_err(|e| ApiError::internal(format!("cannot remove the cache of {}: {e}", key.0)))
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
