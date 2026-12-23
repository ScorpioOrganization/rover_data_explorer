//! The `/api/v1` routes (the endpoints are listed in `docs/api.md`).

mod cache;
mod events;
mod query;
mod scene;
mod sessions;
mod templates;
mod templates_bind;
mod voxels;
pub(crate) mod workspaces;

use axum::Router;
use axum::routing::{delete, get, post};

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

/// The routes of the sessions, query, voxel, scene, workspace and template API and the events WebSocket.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/sessions", get(sessions::list))
        .route("/api/v1/sessions/{key}/ingest", post(sessions::ingest))
        .route("/api/v1/sessions/{key}/schema", get(sessions::schema))
        .route("/api/v1/sessions/{key}/report", get(sessions::report))
        .route("/api/v1/sessions/{key}/cache", delete(cache::remove))
        .route("/api/v1/sessions/{key}/query", post(query::query))
        .route("/api/v1/sessions/{key}/conditions", post(query::conditions))
        .route("/api/v1/sessions/{key}/records", get(query::records))
        .route("/api/v1/sessions/{key}/record", get(query::record))
        .route(
            "/api/v1/sessions/{key}/availability",
            get(query::availability),
        )
        .route(
            "/api/v1/sessions/{key}/timeline-events",
            get(query::timeline_events),
        )
        .route("/api/v1/sessions/{key}/export", post(query::export))
        .route(
            "/api/v1/sessions/{key}/workspaces/{name}",
            get(workspaces::get).put(workspaces::put),
        )
        // `{name}` does not match an empty segment.
        .route(
            "/api/v1/sessions/{key}/workspaces/",
            get(workspaces::empty_name).put(workspaces::empty_name),
        )
        .route(
            "/api/v1/sessions/{key}/templates/{id}/bind",
            post(templates_bind::bind),
        )
        .route(
            "/api/v1/sessions/{key}/voxels/{entry}/info",
            get(voxels::info),
        )
        .route(
            "/api/v1/sessions/{key}/voxels/{entry}/state",
            get(voxels::state),
        )
        .route(
            "/api/v1/sessions/{key}/voxels/{entry}/deltas",
            get(voxels::deltas),
        )
        .route(
            "/api/v1/sessions/{key}/voxels/{entry}/probe",
            get(voxels::probe),
        )
        .route("/api/v1/sessions/{key}/scene/pose", get(scene::pose))
        .route("/api/v1/sessions/{key}/scene/joints", get(scene::joints))
        .route(
            "/api/v1/sessions/{key}/scene/overlays",
            get(scene::overlays),
        )
        .route("/api/v1/templates", get(templates::list))
        .route("/api/v1/events", get(events::events))
}
