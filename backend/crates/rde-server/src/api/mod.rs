//! The `/api/v1` routes of M1 (the endpoints are listed in `docs/api.md`).

mod events;
mod sessions;

use axum::Router;
use axum::routing::{get, post};

use crate::error::ApiError;
use crate::state::AppState;

/// Runs blocking work (file system, index rebuilds) off the async workers.
pub(crate) async fn blocking<T, F>(work: F) -> Result<T, ApiError>
where
    F: FnOnce() -> Result<T, ApiError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| ApiError::internal(format!("request task failed: {e}")))?
}

/// The routes of the sessions API and the events WebSocket.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/sessions", get(sessions::list))
        .route("/api/v1/sessions/{key}/ingest", post(sessions::ingest))
        .route("/api/v1/sessions/{key}/schema", get(sessions::schema))
        .route("/api/v1/sessions/{key}/report", get(sessions::report))
        .route("/api/v1/events", get(events::events))
}
