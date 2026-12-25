//! The axum server: API and static files.

mod api;
pub mod config;
mod error;
pub mod host_guard;
pub mod ingest_queue;
pub mod principal;
pub mod queries;
pub mod sessions_index;
pub mod state;
mod static_files;
pub mod tls;

use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::Method;
use axum::routing::{any, get};
use axum::{Json, Router, middleware};
use serde::Serialize;

pub use api::workspaces::valid_workspace_name;
pub use error::ApiError;
pub use ingest_queue::IngestQueue;
pub use principal::Principal;
pub use queries::{QueryPool, SessionQueries};
pub use sessions_index::SessionIndex;
pub use state::AppState;

/// Largest request body in bytes (2 MiB, as axum's default, set here so it has one name): a
/// larger one is answered `413` (plain text, from axum). The web UI's workspace import takes files
/// up to this size (`MAX_IMPORT_BYTES` in `frontend/src/app/persistence/exportMenu.ts`), so an
/// imported workspace can be saved.
pub const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;

/// Body of `GET /api/v1/health`.
#[derive(Debug, Serialize)]
pub struct Health {
    pub status: &'static str,
    pub version: &'static str,
    /// The data dir of the config, shown by the session picker.
    pub data_dir: String,
}

async fn health(_principal: Principal, State(state): State<AppState>) -> Json<Health> {
    Json(Health {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
        data_dir: state.config.data_dir.display().to_string(),
    })
}

async fn api_not_found(request: Request) -> ApiError {
    ApiError::not_found(format!("no API route {}", request.uri().path()))
}

async fn method_not_allowed(method: Method, request: Request) -> ApiError {
    ApiError::method_not_allowed(format!(
        "{method} is not allowed on {}",
        request.uri().path()
    ))
}

/// The version of the linked DuckDB library (`SELECT version()` on an in memory database), for
/// example `v2.0.1`.
pub fn duckdb_version() -> Result<String, duckdb::Error> {
    let connection = duckdb::Connection::open_in_memory()?;
    connection.query_row("SELECT version()", [], |row| row.get(0))
}

/// Builds the application: `/api/v1/*` handlers, JSON 404 for other `/api` paths, JSON 405 for a
/// known API path called with another method, and the web UI for everything else when a static
/// directory is configured (a missing file under `/assets/` is a 404, any other unknown path gets
/// `index.html`). The Host allowlist (`host_guard`) covers every route; every 5xx answer is logged
/// (`error::log_server_errors`).
pub fn router(state: AppState) -> Router {
    let app = Router::new()
        .route("/api/v1/health", get(health))
        .merge(api::routes())
        .method_not_allowed_fallback(method_not_allowed)
        .route("/api", any(api_not_found))
        // `{*rest}` does not match an empty segment, so `/api/` needs its own route.
        .route("/api/", any(api_not_found))
        .route("/api/{*rest}", any(api_not_found));
    let app = match &state.config.static_dir {
        Some(dir) => app
            // A missing file below /assets/ is a plain 404; the SPA fallback below would answer a
            // stale hashed script with HTML (status 200).
            .nest_service("/assets", static_files::assets(dir))
            .fallback_service(static_files::service(dir)),
        None => app.fallback(api_not_found),
    };
    app.layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            host_guard::guard,
        ))
        // Outermost: every 5xx answer is logged once, also one of a layer above.
        .layer(middleware::from_fn(error::log_server_errors))
        .with_state(state)
}
