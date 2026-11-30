//! The axum server: API and static files.

pub mod config;
mod error;
mod static_files;

use std::path::PathBuf;

use axum::extract::Request;
use axum::routing::{any, get};
use axum::{Json, Router};
use serde::Serialize;

pub use error::ApiError;

/// Shared state of every handler (M1.15 extends it).
#[derive(Debug, Clone)]
pub struct AppState {
    /// Directory of the built web UI; `None` means API only.
    pub static_dir: Option<PathBuf>,
}

/// Body of `GET /api/v1/health`.
#[derive(Debug, Serialize)]
pub struct Health {
    pub status: &'static str,
    pub version: &'static str,
}

async fn health() -> Json<Health> {
    Json(Health {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

async fn api_not_found(request: Request) -> ApiError {
    ApiError::not_found(format!("no API route {}", request.uri().path()))
}

/// Builds the application: `/api/v1/*` handlers, JSON 404 for other `/api` paths, and the web UI
/// for everything else when a static directory is configured (a missing file under `/assets/` is
/// a 404, any other unknown path gets `index.html`).
pub fn router(state: AppState) -> Router {
    let app = Router::new()
        .route("/api/v1/health", get(health))
        .route("/api", any(api_not_found))
        // `{*rest}` does not match an empty segment, so `/api/` needs its own route.
        .route("/api/", any(api_not_found))
        .route("/api/{*rest}", any(api_not_found));
    match &state.static_dir {
        Some(dir) => app
            // A missing file below /assets/ is a plain 404; the SPA fallback below would answer a
            // stale hashed script with HTML (status 200).
            .nest_service("/assets", static_files::assets(dir))
            .fallback_service(static_files::service(dir)),
        None => app.fallback(api_not_found),
    }
}
