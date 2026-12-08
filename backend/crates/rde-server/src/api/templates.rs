//! `GET /api/v1/templates`: the workspace templates of `templates_dir`, read per request.

use std::path::Path;

use axum::Json;
use axum::extract::State;
use rde_model::{Workspace, parse_workspace};

use super::blocking;
use crate::error::ApiError;
use crate::principal::Principal;
use crate::state::AppState;

/// The `*.json` files of `dir` that parse as workspaces, sorted by file name. A file that does
/// not parse is left out with a log warning; a missing dir has none.
fn load(dir: &Path) -> Result<Vec<Workspace>, ApiError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(ApiError::internal(format!(
                "cannot list the templates in {}: {e}",
                dir.display()
            )));
        }
    };
    let mut files: Vec<_> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json") && path.is_file())
        .collect();
    files.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    let mut templates = Vec::with_capacity(files.len());
    for file in files {
        let parsed = std::fs::read_to_string(&file)
            .map_err(|e| e.to_string())
            .and_then(|text| parse_workspace(&text).map_err(|e| e.to_string()));
        match parsed {
            Ok(workspace) => templates.push(workspace),
            Err(e) => tracing::warn!("template {} left out: {e}", file.display()),
        }
    }
    Ok(templates)
}

/// `GET /api/v1/templates`: `[Workspace]`.
pub async fn list(
    _principal: Principal,
    State(state): State<AppState>,
) -> Result<Json<Vec<Workspace>>, ApiError> {
    let dir = state.config.templates_dir.clone();
    blocking(move || load(&dir)).await.map(Json)
}
